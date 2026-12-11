from flask import Flask, render_template, request, jsonify, Response
import joblib
import pandas as pd
import numpy as np
import requests
import json
import os
import unicodedata
import time
from threading import Lock
from pathlib import Path
from shapely.geometry import shape, mapping, Point
from shapely.prepared import prep


app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 64 * 1024


@app.after_request
def add_response_headers(response):
    """Apply conservative browser security and API cache headers."""
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault(
        "Permissions-Policy",
        "camera=(), microphone=(), geolocation=()"
    )

    if request.path in ("/health", "/predict", "/search-location", "/live-risk-locations", "/susceptibility-samples"):
        response.headers["Cache-Control"] = "no-store"

    # Allow the Vercel-hosted frontend to call the Render prediction API.
    # Same-origin Render requests do not need CORS; only HTTPS Vercel origins
    # are reflected for the prediction endpoint.
    if request.path == "/predict":
        origin = request.headers.get("Origin", "")
        if origin.startswith("https://") and origin.endswith(".vercel.app"):
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Methods"] = "POST, OPTIONS"
            response.headers["Access-Control-Allow-Headers"] = "Content-Type"
            response.headers["Vary"] = "Origin"

    if request.endpoint == "static":
        # Static CSS/JS/images can be reused briefly between page visits.
        # Keep this short so a new deployment is picked up promptly.
        response.headers["Cache-Control"] = "public, max-age=3600"

    return response

@app.errorhandler(413)
def handle_payload_too_large(_error):
    """Return a predictable response when an API payload exceeds the limit."""
    message = "Request is too large. Please reduce the submitted data and try again."

    if request.path in ("/predict", "/search-location"):
        return jsonify({"error": message}), 413

    return message, 413


# ---------------------------------
# SEO: Sitemap
# ---------------------------------

@app.route("/sitemap.xml")
def sitemap():

    pages = [
        "https://landslidegaurd-ner.onrender.com/",
        "https://landslidegaurd-ner.onrender.com/about",
        "https://landslidegaurd-ner.onrender.com/early-warning",
        "https://landslidegaurd-ner.onrender.com/sources",
    ]

    urls = "".join(
        f"<url><loc>{url}</loc></url>"
        for url in pages
    )

    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
        f"{urls}"
        "</urlset>"
    )

    return Response(xml, mimetype="application/xml")


# ---------------------------------
# SEO: Robots.txt
# ---------------------------------

@app.route("/robots.txt")
def robots():

    content = """User-agent: *
Allow: /

Sitemap: https://landslidegaurd-ner.onrender.com/sitemap.xml
"""

    return Response(content, mimetype="text/plain")


# ============================================================
# PATHS
# ============================================================

BASE = Path(__file__).resolve().parent

MODEL_PATH = BASE / "models" / "landslide_model_dynamic.pkl"
DATASET_PATH = BASE / "data" / "ner_dataset.csv"
DYNAMIC_DATASET_PATH = BASE / "data" / "ner_dataset_dynamic.csv"
GEOJSON_PATH = BASE / "data" / "india_states.geojson"

OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"


# ============================================================
# MODEL FEATURES
# ============================================================

FEATURES = [
    "elevation",
    "slope",
    "aspect",
    "annual_rainfall",
    "soil_clay",
    "soil_sand",
    "soil_ph",
    "rainfall_24h",
    "rainfall_3day",
    "rainfall_7day",
]


STATIC_FEATURES = [
    "elevation",
    "slope",
    "aspect",
    "annual_rainfall",
    "soil_clay",
    "soil_sand",
    "soil_ph",
]


# ============================================================
# NER STATES
# ============================================================

SUPPORTED_STATES = {
    "Arunachal Pradesh",
    "Assam",
    "Manipur",
    "Meghalaya",
    "Mizoram",
    "Nagaland",
    "Sikkim",
    "Tripura",
}


def norm(value):

    text = unicodedata.normalize(
        "NFKD",
        str(value or "")
    )

    text = "".join(
        char
        for char in text
        if not unicodedata.combining(char)
    )

    return " ".join(
        text.strip().lower().split()
    )


SUPPORTED_NORMALIZED = {
    norm(state)
    for state in SUPPORTED_STATES
}


# ============================================================
# GLOBAL STATE
# ============================================================

model = None

environment_data = None

india_geojson = None

# Prepared state polygons make repeated dataset point checks inexpensive.
STATE_BOUNDARY_GEOMETRIES = []

NER_GEOJSON_TEXT = "{}"


# This is a model-output classification threshold.
# It is NOT a calibrated operational landslide-warning threshold.
MODEL_THRESHOLD = 0.50


# ============================================================
# HTTP / WEATHER CACHE
# ============================================================

HTTP = requests.Session()

HTTP.headers.update({
    "User-Agent":
        "LandslideGuard-NER/1.0 educational prototype"
})


WEATHER_CACHE = {}
WEATHER_CACHE_MAX_ENTRIES = 512
WEATHER_CACHE_TTL = 300


# Dashboard overview refreshes independently of single-location predictions.
LIVE_RISK_LOCATIONS_CACHE_TTL = 5 * 60
LIVE_RISK_LOCATIONS_CACHE = {"time": 0, "data": None}
LOCATION_NAME_CACHE = {}
LOCATION_GEOCODE_LOCK = Lock()
NOMINATIM_LAST_REQUEST = 0.0
SUSCEPTIBILITY_SAMPLES_CACHE = {"time": 0, "data": None}
SUSCEPTIBILITY_SAMPLES_CACHE_TTL = 6 * 60 * 60

WEATHER_RETRY_COUNT = 2

WEATHER_RETRY_DELAY = 1.5


# ============================================================
# GEOJSON HELPERS
# ============================================================

def get_state_name(properties):

    keys = [

        "shapeName",
        "shape_name",
        "NAME_1",
        "NAME1",
        "st_nm",
        "ST_NM",
        "state_name",
        "STATE_NAME",
        "STATE",
        "State",
        "name",
        "NAME"

    ]

    for key in keys:

        value = properties.get(key)

        if value:

            return str(
                value
            ).strip()


    for value in properties.values():

        if norm(value) in SUPPORTED_NORMALIZED:

            return str(
                value
            ).strip()


    return "Unknown"


# ============================================================
# POINT ON SEGMENT
# ============================================================

def point_on_segment(
    point,
    a,
    b,
    tolerance=1e-9
):

    x, y = point

    x1, y1 = a

    x2, y2 = b


    cross = (
        (x - x1) * (y2 - y1)
        -
        (y - y1) * (x2 - x1)
    )


    if abs(cross) > tolerance:

        return False


    return (
        min(x1, x2) - tolerance
        <= x
        <=
        max(x1, x2) + tolerance

        and

        min(y1, y2) - tolerance
        <= y
        <=
        max(y1, y2) + tolerance
    )


# ============================================================
# POINT IN RING
# ============================================================

def point_in_ring(
    point,
    ring
):

    if not ring or len(ring) < 3:

        return False


    x, y = point

    inside = False

    j = len(ring) - 1


    for i in range(
        len(ring)
    ):

        xi, yi = ring[i]

        xj, yj = ring[j]


        if point_on_segment(
            point,
            (xi, yi),
            (xj, yj)
        ):

            return True


        if (yi > y) != (yj > y):

            denominator = yj - yi


            if abs(
                denominator
            ) > 1e-12:

                x_intersection = (
                    (xj - xi)
                    *
                    (y - yi)
                    /
                    denominator
                    +
                    xi
                )


                if x < x_intersection:

                    inside = not inside


        j = i


    return inside


# ============================================================
# POINT IN POLYGON
# ============================================================

def point_in_polygon(
    point,
    polygon
):

    if not polygon:

        return False


    if not point_in_ring(
        point,
        polygon[0]
    ):

        return False


    for hole in polygon[1:]:

        if point_in_ring(
            point,
            hole
        ):

            return False


    return True


# ============================================================
# POINT IN MULTIPOLYGON
# ============================================================

def point_in_multipolygon(
    point,
    multipolygon
):

    return any(

        point_in_polygon(
            point,
            polygon
        )

        for polygon
        in
        (multipolygon or [])

    )


# ============================================================
# STATE FROM COORDINATES
# ============================================================

def get_state_from_coordinates(
    lat,
    lon
):
    """
    Resolve a coordinate against pre-built, prepared state polygons.
    Prepared Shapely geometries avoid re-walking every GeoJSON ring for
    every historical dataset row.
    """
    try:
        point = Point(float(lon), float(lat))
    except (TypeError, ValueError):
        return None

    for state, prepared_geometry in STATE_BOUNDARY_GEOMETRIES:
        try:
            if prepared_geometry.covers(point):
                return state
        except Exception:
            continue

    return None

# ============================================================
# CHECK SUPPORTED NER LOCATION
# ============================================================

def is_supported_location(
    lat,
    lon
):

    state = get_state_from_coordinates(
        lat,
        lon
    )


    return (
        bool(state)
        and
        norm(state)
        in
        SUPPORTED_NORMALIZED,

        state
    )


# ============================================================
# LOAD PROJECT
# ============================================================

def load_project():

    global model

    global environment_data

    global india_geojson

    global NER_GEOJSON_TEXT


    # --------------------------------------------------------
    # MODEL
    # --------------------------------------------------------

    if not MODEL_PATH.exists():

        raise FileNotFoundError(

            "Dynamic model not found:\n"
            f"{MODEL_PATH}\n\n"
            "Make sure models/landslide_model_dynamic.pkl exists."
        )


    model = joblib.load(
        MODEL_PATH
    )


    print(
        "Model loaded:",
        MODEL_PATH.name
    )


    print(
        "Model type:",
        type(model).__name__
    )


    # --------------------------------------------------------
    # VERIFY MODEL FEATURES
    # --------------------------------------------------------

    model_features = getattr(
        model,
        "feature_names_in_",
        None
    )


    if model_features is not None:

        model_features = list(
            model_features
        )


        print(
            "Model features:",
            model_features
        )


        if model_features != FEATURES:

            raise ValueError(

                "MODEL FEATURE MISMATCH.\n\n"

                f"Model expects:\n"
                f"{model_features}\n\n"

                f"Backend provides:\n"
                f"{FEATURES}\n\n"

                "Use the dynamic model generated "
                "from the matching dataset."
            )


    # --------------------------------------------------------
    # DATASET
    # --------------------------------------------------------

    if not DATASET_PATH.exists():

        raise FileNotFoundError(
            f"Dataset not found:\n{DATASET_PATH}"
        )


    environment_data = pd.read_csv(
        DATASET_PATH
    )


    required_columns = [
        "latitude",
        "longitude"
    ] + STATIC_FEATURES


    missing_columns = [

        column

        for column
        in required_columns

        if column
        not in
        environment_data.columns

    ]


    if missing_columns:

        raise ValueError(

            "ner_dataset.csv is missing: "
            +
            ", ".join(
                missing_columns
            )
        )


    for column in required_columns:

        environment_data[column] = pd.to_numeric(

            environment_data[column],

            errors="coerce"

        )


    environment_data = (

        environment_data

        .dropna(
            subset=required_columns
        )

        .reset_index(
            drop=True
        )

    )


    if environment_data.empty:

        raise ValueError(
            "ner_dataset.csv contains no usable environmental rows."
        )


    print(
        "Environmental rows:",
        len(environment_data)
    )


    # --------------------------------------------------------
    # GEOJSON
    # --------------------------------------------------------

    if not GEOJSON_PATH.exists():

        raise FileNotFoundError(
            f"GeoJSON not found:\n{GEOJSON_PATH}"
        )


    with open(
        GEOJSON_PATH,
        "r",
        encoding="utf-8"
    ) as file:

        india_geojson = json.load(
            file
        )

    # Build prepared state polygons once at startup. The historical
    # susceptibility endpoint can contain many thousands of coordinates.
    global STATE_BOUNDARY_GEOMETRIES
    STATE_BOUNDARY_GEOMETRIES = []
    for feature in india_geojson.get("features", []):
        geometry_data = feature.get("geometry") or {}
        if not geometry_data:
            continue
        state_name = get_state_name(feature.get("properties") or {})
        try:
            state_geometry = shape(geometry_data)
            if not state_geometry.is_empty and state_geometry.is_valid:
                STATE_BOUNDARY_GEOMETRIES.append(
                    (state_name, prep(state_geometry))
                )
        except Exception as exc:
            print("STATE BOUNDARY PREPARATION SKIPPED:", state_name, repr(exc))

    print("Prepared state boundary geometries:", len(STATE_BOUNDARY_GEOMETRIES))


    # --------------------------------------------------------
    # BUILD NER GEOJSON
    # --------------------------------------------------------

    ner_features = []


    for feature in india_geojson.get(
        "features",
        []
    ):

        state = get_state_name(
            feature.get(
                "properties"
            )
            or {}
        )


        if (
            norm(state)
            not in
            SUPPORTED_NORMALIZED
        ):

            continue


        copy_feature = dict(
            feature
        )


        geometry = feature.get(
            "geometry"
        )


        if geometry:

            try:

                copy_feature[
                    "geometry"
                ] = mapping(

                    shape(
                        geometry
                    ).simplify(
                        0.005,
                        preserve_topology=True
                    )

                )

            except Exception:

                pass


        ner_features.append(
            copy_feature
        )


    NER_GEOJSON_TEXT = json.dumps(

        {
            "type":
                "FeatureCollection",

            "features":
                ner_features
        },

        ensure_ascii=False,

        separators=(
            ",",
            ":"
        )
    )


    print(
        "NER boundary features:",
        len(ner_features)
    )


    print(
        "============================================"
    )


    print(
        "LANDSLIDEGUARD READY"
    )


    print(
        "Dynamic model: ENABLED"
    )


    print(
        "Browser rainfall support: ENABLED"
    )


    print(
        "Server rainfall fallback: ENABLED"
    )


    print(
        "============================================"
    )


# ============================================================
# WEATHER CACHE KEY
# ============================================================

def weather_key(
    lat,
    lon
):

    return (

        round(
            float(lat),
            4
        ),

        round(
            float(lon),
            4
        )

    )


# ============================================================
# PARSE OPEN-METEO RESPONSE
# ============================================================

def _parse_open_meteo_response(
    data
):

    hourly = (
        data.get(
            "hourly"
        )
        or {}
    )


    rainfall_values = (
        hourly.get(
            "rain"
        )
    )


    if rainfall_values is None:

        raise RuntimeError(
            "Open-Meteo returned no hourly rainfall."
        )


    rainfall = np.asarray(
        rainfall_values,
        dtype=float
    )


    rainfall = np.nan_to_num(

        rainfall,

        nan=0.0,

        posinf=0.0,

        neginf=0.0
    )


    if len(rainfall) < 168:

        raise RuntimeError(

            f"Only {len(rainfall)} "
            "hourly rainfall values were returned."
        )


    current = (
        data.get(
            "current"
        )
        or {}
    )


    result = {

        "rainfall_24h":
            round(
                float(
                    np.sum(
                        rainfall[-24:]
                    )
                ),
                2
            ),

        "rainfall_3day":
            round(
                float(
                    np.sum(
                        rainfall[-72:]
                    )
                ),
                2
            ),

        "rainfall_7day":
            round(
                float(
                    np.sum(
                        rainfall[-168:]
                    )
                ),
                2
            ),

        "current_rain":
            round(
                float(
                    current.get(
                        "rain",
                        0
                    )
                    or
                    0
                ),
                2
            ),

        "current_precipitation":
            round(
                float(
                    current.get(
                        "precipitation",
                        0
                    )
                    or
                    0
                ),
                2
            ),

        "source":
            "Open-Meteo",

        "mode":
            "server-live"
    }


    for key in (

        "rainfall_24h",

        "rainfall_3day",

        "rainfall_7day",

        "current_rain",

        "current_precipitation"

    ):

        if (
            not np.isfinite(
                result[key]
            )
            or
            result[key] < 0
        ):

            raise RuntimeError(
                f"Invalid rainfall value returned for {key}."
            )


    return result


# ============================================================
# SERVER-SIDE LIVE RAINFALL
# ============================================================

def get_live_rainfall(
    lat,
    lon
):

    key = weather_key(
        lat,
        lon
    )


    now = time.time()


    cached = WEATHER_CACHE.get(
        key
    )


    if (
        cached
        and
        now - cached["time"]
        <
        WEATHER_CACHE_TTL
    ):

        print(
            "Using cached server weather"
        )

        return dict(
            cached["data"]
        )


    params = {

        "latitude":
            lat,

        "longitude":
            lon,

        "current":
            "rain,precipitation",

        "hourly":
            "rain",

        "past_hours":
            168,

        "forecast_hours":
            1,

        "timezone":
            "auto",

        "cell_selection":
            "land"
    }


    last_error = None


    for attempt in range(
        1,
        WEATHER_RETRY_COUNT + 1
    ):

        try:

            print(

                f"Fetching live rainfall "
                f"{lat:.5f}, {lon:.5f} "
                f"(attempt "
                f"{attempt}/"
                f"{WEATHER_RETRY_COUNT})"

            )


            start = time.time()


            response = HTTP.get(

                OPEN_METEO_URL,

                params=params,

                timeout=(
                    4,
                    10
                )
            )


            elapsed = round(
                time.time()
                -
                start,
                2
            )


            print(

                "Open-Meteo status:",

                response.status_code,

                "| time:",

                elapsed,

                "seconds"

            )


            response.raise_for_status()


            result = _parse_open_meteo_response(
                response.json()
            )


            if key not in WEATHER_CACHE and len(WEATHER_CACHE) >= WEATHER_CACHE_MAX_ENTRIES:
                WEATHER_CACHE.pop(next(iter(WEATHER_CACHE)))

            WEATHER_CACHE[key] = {
                "time": time.time(),
                "data": result
            }


            print(
                "SERVER LIVE RAINFALL:",
                result
            )


            return dict(
                result
            )


        except requests.Timeout as exc:

            last_error = RuntimeError(
                "Live rainfall request timed out."
            )


            print(
                "Open-Meteo timeout:",
                repr(exc)
            )


        except requests.HTTPError as exc:

            last_error = RuntimeError(

                f"Open-Meteo returned "
                f"HTTP {response.status_code}."

            )


            print(
                "Open-Meteo HTTP error:",
                repr(exc)
            )


            if response.status_code not in (
                429,
                500,
                502,
                503,
                504
            ):

                break


        except requests.RequestException as exc:

            last_error = RuntimeError(

                "Live rainfall service "
                "is temporarily unavailable."

            )


            print(
                "Open-Meteo request error:",
                repr(exc)
            )


        except Exception as exc:

            last_error = RuntimeError(

                f"Live rainfall processing failed: {exc}"

            )


            print(
                "Open-Meteo processing error:",
                repr(exc)
            )


            break


        if (
            attempt
            <
            WEATHER_RETRY_COUNT
        ):

            time.sleep(
                WEATHER_RETRY_DELAY
                *
                attempt
            )


    raise (
        last_error
        or
        RuntimeError(
            "Live rainfall service "
            "is temporarily unavailable."
        )
    )


# ============================================================
# VALIDATE BROWSER WEATHER
# ============================================================

def normalize_client_weather(
    client_weather
):

    """
    Validate rainfall supplied by the browser.

    Preferred architecture:

        Browser
          ↓
        Open-Meteo
          ↓
        /predict
          ↓
        Random Forest

    This prevents Render from having to contact Open-Meteo
    for every prediction.
    """

    if not isinstance(
        client_weather,
        dict
    ):

        return None


    try:

        weather = {

            "rainfall_24h":
                round(
                    float(
                        client_weather[
                            "rainfall_24h"
                        ]
                    ),
                    2
                ),

            "rainfall_3day":
                round(
                    float(
                        client_weather[
                            "rainfall_3day"
                        ]
                    ),
                    2
                ),

            "rainfall_7day":
                round(
                    float(
                        client_weather[
                            "rainfall_7day"
                        ]
                    ),
                    2
                ),

            "current_rain":
                round(
                    float(
                        client_weather.get(
                            "current_rain",
                            0
                        )
                        or
                        0
                    ),
                    2
                ),

            "current_precipitation":
                round(
                    float(
                        client_weather.get(
                            "current_precipitation",
                            0
                        )
                        or
                        0
                    ),
                    2
                ),

            "source":
                str(
                    client_weather.get(
                        "source",
                        "Open-Meteo"
                    )
                ),

            "mode":
                str(
                    client_weather.get(
                        "mode",
                        "browser-live"
                    )
                )
        }


    except (
        KeyError,
        TypeError,
        ValueError
    ):

        return None


    numeric_keys = (

        "rainfall_24h",

        "rainfall_3day",

        "rainfall_7day",

        "current_rain",

        "current_precipitation"

    )


    for key in numeric_keys:

        value = weather[key]


        if (
            not np.isfinite(value)
            or value < 0
            or value > 10000
        ):
            return None


    # Rainfall accumulation should not decrease
    # as the time window becomes larger.

    if (
        weather["rainfall_3day"]
        +
        1e-9
        <
        weather["rainfall_24h"]
    ):

        return None


    if (
        weather["rainfall_7day"]
        +
        1e-9
        <
        weather["rainfall_3day"]
    ):

        return None


    return weather


# ============================================================
# ENVIRONMENT LOOKUP
# ============================================================

def nearest_environment(
    lat,
    lon
):

    distance = (

        (
            environment_data[
                "latitude"
            ]
            -
            lat
        )
        **
        2

        +

        (
            environment_data[
                "longitude"
            ]
            -
            lon
        )
        **
        2

    )


    return environment_data.loc[
        distance.idxmin()
    ]


# ============================================================
# EARLY WARNING TRIGGER
# ============================================================

def early_warning_info(
    rainfall_24h,
    rainfall_3day,
    rainfall_7day
):

    rainfall_24h = float(
        rainfall_24h
    )

    rainfall_3day = float(
        rainfall_3day
    )

    rainfall_7day = float(
        rainfall_7day
    )


    # --------------------------------------------------------
    # PROTOTYPE RAINFALL THRESHOLDS
    # --------------------------------------------------------
    #
    # These are prototype monitoring thresholds.
    #
    # They are NOT calibrated operational NER
    # landslide-warning thresholds.
    #
    # --------------------------------------------------------

    if (

        rainfall_24h >= 100

        or

        rainfall_3day >= 200

        or

        rainfall_7day >= 300

    ):

        return {

            "level":
                "ALERT",

            "css_level":
                "high",

            "triggered":
                True,

            "message":
                "High recent rainfall may increase "
                "landslide triggering potential.",

            "reason":
                "Rainfall trigger threshold exceeded."
        }


    if (

        rainfall_24h >= 50

        or

        rainfall_3day >= 100

        or

        rainfall_7day >= 200

    ):

        return {

            "level":
                "WATCH",

            "css_level":
                "moderate",

            "triggered":
                True,

            "message":
                "Recent rainfall requires continued "
                "monitoring of landslide-prone terrain.",

            "reason":
                "Rainfall monitoring threshold exceeded."
        }


    return {

        "level":
            "NORMAL",

        "css_level":
            "low",

        "triggered":
            False,

        "message":
            "Recent rainfall is below the prototype "
            "monitoring thresholds.",

        "reason":
            "No prototype rainfall trigger detected."
    }


# ============================================================
# RISK
# ============================================================

def risk_info(
    risk
):

    if risk >= 70:

        return (

            "HIGH RISK",

            "high",

            "High model susceptibility score."

        )


    if risk >= 40:

        return (

            "MODERATE RISK",

            "moderate",

            "Moderate model susceptibility score."

        )


    return (

        "LOW RISK",

        "low",

        "Lower model susceptibility score."

    )


# ============================================================
# REASONS
# ============================================================

def build_reasons(
    row,
    state,
    weather
):

    reasons = [

        f"State: {state}"

    ]


    slope = float(
        row["slope"]
    )


    if slope >= 30:

        reasons.append(

            f"Steep terrain detected "
            f"(slope: {slope:.2f}°)."

        )


    elif slope >= 15:

        reasons.append(

            f"Moderately steep terrain detected "
            f"(slope: {slope:.2f}°)."

        )


    else:

        reasons.append(

            f"Relatively gentle terrain detected "
            f"(slope: {slope:.2f}°)."

        )


    reasons.append(

        f"Elevation: "
        f"{float(row['elevation']):.2f} m."

    )


    reasons.append(

        f"Annual rainfall baseline: "
        f"{float(row['annual_rainfall']):.2f} mm."

    )


    reasons.append(

        f"Live rainfall, last 24h: "
        f"{weather['rainfall_24h']:.2f} mm."

    )


    reasons.append(

        f"Live rainfall, last 3 days: "
        f"{weather['rainfall_3day']:.2f} mm."

    )


    reasons.append(

        f"Live rainfall, last 7 days: "
        f"{weather['rainfall_7day']:.2f} mm."

    )


    reasons.append(

        f"Soil: clay "
        f"{float(row['soil_clay']):.2f}%, "
        f"sand "
        f"{float(row['soil_sand']):.2f}%, "
        f"pH "
        f"{float(row['soil_ph']):.2f}."

    )


    reasons.append(

        "This is a prototype susceptibility "
        "indicator, not a guarantee of an "
        "imminent landslide."

    )


    return reasons


# ============================================================
# HOME
# ============================================================

@app.route("/")
def home():

    return render_template(
        "index.html"
    )

# ============================================================
# SEPARATE WEBSITE PAGES
# ============================================================

@app.route("/early-warning")
def early_warning():
    return render_template("early-warning.html")


@app.route("/sources")
def sources():
    return render_template("sources.html")


@app.route("/about")
def about():
    return render_template("about.html")




# ============================================================
# HEALTH
# ============================================================

@app.route("/health")
def health():

    model_features = getattr(
        model,
        "feature_names_in_",
        None
    )

    ready = (
        model is not None
        and environment_data is not None
        and not environment_data.empty
        and bool(STATE_BOUNDARY_GEOMETRIES)
        and bool(india_geojson)
    )

    return jsonify({
        "status": "ok" if ready else "not_ready",
        "model_loaded": model is not None,
        "model": (
            type(model).__name__
            if model is not None
            else None
        ),
        "dynamic_model": True,
        "browser_weather": True,
        "live_rainfall": True,
        "feature_count": len(FEATURES),
        "features": FEATURES,
        "model_features": (
            list(model_features)
            if model_features is not None
            else FEATURES
        ),
        "threshold": MODEL_THRESHOLD,
        "environment_rows": len(environment_data) if environment_data is not None else 0,
        "state_boundary_count": len(STATE_BOUNDARY_GEOMETRIES),
        "supported_states": sorted(SUPPORTED_STATES)
    }), (200 if ready else 503)


# ============================================================
# NER GEOJSON
# ============================================================

@app.route("/ner-states")
def ner_states():

    return Response(

        NER_GEOJSON_TEXT,

        status=200,

        mimetype=
            "application/geo+json",

        headers={

            "Cache-Control":
                "public, max-age=3600"

        }

    )


# ============================================================
# INDIA GEOJSON
# ============================================================

@app.route("/search-location", methods=["POST"])
def search_location():

    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({
            "error": "A JSON object containing a location is required."
        }), 400

    query = str(data.get("location", "")).strip()

    if not query:
        return jsonify({
            "error": "Enter a location to search."
        }), 400

    if len(query) > 120:
        return jsonify({
            "error": "Location search must be 120 characters or fewer."
        }), 400

    try:

        response = HTTP.get(
            "https://geocoding-api.open-meteo.com/v1/search",
            params={
                "name": query,
                "count": 1,
                "language": "en",
                "format": "json",
                "countryCode": "IN"
            },
            timeout=(5, 15)
        )

        response.raise_for_status()

        data = response.json()

        results = data.get("results", [])

        if not results:
            return jsonify({
                "error": f'No location found for "{query}".'
            }), 404

        result = results[0]

        lat = float(result["latitude"])
        lon = float(result["longitude"])

        if not (
            np.isfinite(lat)
            and np.isfinite(lon)
            and -90 <= lat <= 90
            and -180 <= lon <= 180
        ):
            return jsonify({
                "error": "Location service returned invalid coordinates."
            }), 502

        supported, state = is_supported_location(
            lat,
            lon
        )

        display_parts = []

        if result.get("name"):
            display_parts.append(
                result["name"]
            )

        if result.get("admin1"):
            display_parts.append(
                result["admin1"]
            )

        if result.get("country"):
            display_parts.append(
                result["country"]
            )

        display_name = ", ".join(
            dict.fromkeys(display_parts)
        )

        return jsonify({

            "latitude": lat,

            "longitude": lon,

            "display_name":
                display_name or query,

            "state":
                state,

            "supported":
                supported

        })

    except requests.Timeout as exc:

        print(
            "Open-Meteo geocoding timeout:",
            repr(exc)
        )

        return jsonify({
            "error":
                "Location search timed out. "
                "Please try again."
        }), 503

    except requests.RequestException as exc:

        print(
            "Open-Meteo geocoding error:",
            repr(exc)
        )

        return jsonify({
            "error":
                "Location search is temporarily "
                "unavailable. Please try again."
        }), 503

    except (
        KeyError,
        TypeError,
        ValueError
    ) as exc:

        print(
            "Location response error:",
            repr(exc)
        )

        return jsonify({
            "error":
                "Invalid location response received."
        }), 502

# ============================================================
# PREDICTION
# ============================================================

@app.route(
    "/predict",
    methods=["POST"]
)
def predict():

    start = time.time()


    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({
            "error": "A JSON object containing latitude and longitude is required."
        }), 400

    if model is None or environment_data is None or environment_data.empty:
        return jsonify({
            "error": "Prediction service is not ready. Please try again later."
        }), 503


    # --------------------------------------------------------
    # COORDINATES
    # --------------------------------------------------------

    try:

        lat = float(
            data["latitude"]
        )


        lon = float(
            data["longitude"]
        )


    except (
        KeyError,
        TypeError,
        ValueError
    ):

        return jsonify({

            "error":
                "Valid latitude and longitude are required."

        }), 400


    if not (

        np.isfinite(lat)

        and

        np.isfinite(lon)

        and

        -90 <= lat <= 90

        and

        -180 <= lon <= 180

    ):

        return jsonify({

            "error":
                "Invalid Earth coordinates."

        }), 400


    try:

        # ----------------------------------------------------
        # NER VALIDATION
        # ----------------------------------------------------

        supported, state = (
            is_supported_location(
                lat,
                lon
            )
        )


        print(

            f"Prediction request: "
            f"lat={lat:.6f}, "
            f"lon={lon:.6f}, "
            f"state={state}, "
            f"supported={supported}"

        )


        if not supported:

            state_text = (

                state

                or

                "outside the supported "
                "Northeast India region"

            )


            return jsonify({

                "supported":
                    False,

                "state":
                    state_text,

                "error":
                    "Prediction is available "
                    "only for Northeast India.",

                "title":
                    "Northeast India only",

                "message":
                    f"Selected location is "
                    f"in {state_text}.",

                "supported_states":
                    sorted(
                        SUPPORTED_STATES
                    )

            }), 403


        # ----------------------------------------------------
        # STATIC ENVIRONMENT
        # ----------------------------------------------------

        row = nearest_environment(
            lat,
            lon
        )


        print(
            "Nearest environmental point found."
        )


        # ----------------------------------------------------
        # WEATHER INPUT
        # ----------------------------------------------------
        #
        # PREFERRED:
        #
        # Browser
        #    ↓
        # Open-Meteo
        #    ↓
        # /predict + weather
        #    ↓
        # Random Forest
        #
        # FALLBACK:
        #
        # Older frontend
        #    ↓
        # /predict
        #    ↓
        # Server Open-Meteo
        #
        # This is the important Render fix.
        # ----------------------------------------------------

        client_weather = (
            normalize_client_weather(
                data.get(
                    "weather"
                )
            )
        )


        if client_weather is not None:

            weather = client_weather


            print(

                "Using browser-supplied "
                "Open-Meteo rainfall:",

                weather

            )


        else:

            if "weather" in data:

                print(

                    "Browser weather payload "
                    "was missing/invalid; "
                    "using server weather fallback."

                )

            else:

                print(

                    "No browser weather supplied; "
                    "using server weather fallback."

                )


            weather = get_live_rainfall(
                lat,
                lon
            )


        # ----------------------------------------------------
        # EXACT 10 MODEL FEATURES
        # ----------------------------------------------------

        values = [

            float(
                row["elevation"]
            ),

            float(
                row["slope"]
            ),

            float(
                row["aspect"]
            ),

            float(
                row["annual_rainfall"]
            ),

            float(
                row["soil_clay"]
            ),

            float(
                row["soil_sand"]
            ),

            float(
                row["soil_ph"]
            ),

            float(
                weather[
                    "rainfall_24h"
                ]
            ),

            float(
                weather[
                    "rainfall_3day"
                ]
            ),

            float(
                weather[
                    "rainfall_7day"
                ]
            )

        ]


        if not np.all(
            np.isfinite(values)
        ):

            raise ValueError(
                "Model input contains non-finite values."
            )


        features = pd.DataFrame(

            [values],

            columns=FEATURES

        )


        print(

            "Model input:",

            features.to_dict(
                orient="records"
            )[0]

        )


        # ----------------------------------------------------
        # RANDOM FOREST
        # ----------------------------------------------------

        probability_values = (
            model.predict_proba(
                features
            )
        )


        if (
            probability_values.shape[1]
            <
            2
        ):

            raise RuntimeError(

                "The loaded model does not "
                "provide two-class probabilities."

            )


        classes = list(getattr(model, "classes_", []))
        positive_class_index = (
            classes.index(1)
            if 1 in classes
            else 1
        )

        if positive_class_index >= probability_values.shape[1]:
            raise RuntimeError(
                "The loaded model does not expose a positive-class probability."
            )

        probability = float(
            probability_values[0][positive_class_index]
        )


        probability = float(

            np.clip(
                probability,
                0.0,
                1.0
            )

        )


        risk = float(

            np.clip(
                probability * 100.0,
                0.0,
                100.0
            )

        )


        # ----------------------------------------------------
        # EARLY WARNING
        # ----------------------------------------------------

        early_warning = early_warning_info(

            weather[
                "rainfall_24h"
            ],

            weather[
                "rainfall_3day"
            ],

            weather[
                "rainfall_7day"
            ]

        )


        # ----------------------------------------------------
        # RISK LEVEL
        # ----------------------------------------------------

        level, css_level, summary = (
            risk_info(
                risk
            )
        )


        # ----------------------------------------------------
        # MODEL THRESHOLD WARNING
        # ----------------------------------------------------

        if (
            probability
            >=
            MODEL_THRESHOLD
        ):

            warning = (
                "LANDSLIDE SUSCEPTIBILITY DETECTED"
            )

            warning_css = "high"


        else:

            warning = (
                "LOWER LANDSLIDE SUSCEPTIBILITY"
            )

            warning_css = "low"


        # ----------------------------------------------------
        # TIMING
        # ----------------------------------------------------

        elapsed = round(

            time.time()
            -
            start,

            2

        )


        print(

            f"Prediction complete "
            f"in {elapsed}s | "
            f"Risk={risk:.2f}%"

        )


        # ----------------------------------------------------
        # RESPONSE
        # ----------------------------------------------------

        return jsonify({

            "supported":
                True,


            "state":
                state,


            "risk":
                round(
                    risk,
                    2
                ),


            "early_warning":
                early_warning,


            "probability":
                round(
                    probability,
                    4
                ),


            "threshold":
                MODEL_THRESHOLD,


            "level":
                level,


            "warning":
                warning,


            "warning_css":
                warning_css,


            "css_level":
                css_level,


            "latitude":
                round(
                    lat,
                    6
                ),


            "longitude":
                round(
                    lon,
                    6
                ),


            "summary":
                summary,


            "reasons":
                build_reasons(
                    row,
                    state,
                    weather
                ),


            "model":
                "Random Forest",


            "feature_count":
                len(FEATURES),


            "environment": {

                "elevation":
                    round(
                        float(
                            row[
                                "elevation"
                            ]
                        ),
                        2
                    ),


                "slope":
                    round(
                        float(
                            row[
                                "slope"
                            ]
                        ),
                        2
                    ),


                "aspect":
                    round(
                        float(
                            row[
                                "aspect"
                            ]
                        ),
                        2
                    ),


                "annual_rainfall":
                    round(
                        float(
                            row[
                                "annual_rainfall"
                            ]
                        ),
                        2
                    ),


                "soil_clay":
                    round(
                        float(
                            row[
                                "soil_clay"
                            ]
                        ),
                        2
                    ),


                "soil_sand":
                    round(
                        float(
                            row[
                                "soil_sand"
                            ]
                        ),
                        2
                    ),


                "soil_ph":
                    round(
                        float(
                            row[
                                "soil_ph"
                            ]
                        ),
                        2
                    ),


                # --------------------------------------------
                # LIVE RAINFALL
                # --------------------------------------------

                "rainfall_24h":
                    weather[
                        "rainfall_24h"
                    ],


                "rainfall_3day":
                    weather[
                        "rainfall_3day"
                    ],


                "rainfall_7day":
                    weather[
                        "rainfall_7day"
                    ],


                "current_rain":
                    weather[
                        "current_rain"
                    ],


                "current_precipitation":
                    weather[
                        "current_precipitation"
                    ],


                "weather_source":
                    weather.get(
                        "source",
                        "Open-Meteo"
                    ),


                "weather_mode":
                    weather.get(
                        "mode",
                        "server-live"
                    )

            }

        })


    except Exception as exc:

        elapsed = round(

            time.time()
            -
            start,

            2

        )


        print(

            f"PREDICTION ERROR "
            f"after {elapsed}s:",

            repr(exc)

        )


        return jsonify({
            "error": "Prediction could not be completed. Please retry shortly.",
            "elapsed_seconds": elapsed
        }), 500


def reverse_location_name(lat, lon, fallback_state):
    """Resolve locality details with a keyed server-side provider and OSM fallbacks.

    Only complete-enough results are cached. Failed/empty lookups are deliberately
    not cached, so a temporary provider outage cannot poison a coordinate forever.
    """
    global NOMINATIM_LAST_REQUEST
    cache_key = (round(float(lat), 3), round(float(lon), 3))
    cached = LOCATION_NAME_CACHE.get(cache_key)
    # A locality-only cache entry is incomplete: retry postcode enrichment.
    result = dict(cached) if cached else None
    if cached and cached.get("postcode"):
        return cached

    def normalize(settlement="", area="", district="", state="", postcode="", display_name=""):
        settlement = str(settlement or "").strip()
        area = str(area or "").strip()
        district = str(district or "").strip()
        state = str(state or fallback_state or "").strip()
        postcode = str(postcode or "").strip()

        # Some reverse-geocoders put the country (for example, "India")
        # in the first administrative slot. Never display a country or the
        # state itself as the district; leave it blank so fallbacks can enrich it.
        non_district_values = {
            "india", "ind", "in", "assam", "arunachal pradesh",
            "manipur", "meghalaya", "mizoram", "nagaland",
            "sikkim", "tripura"
        }
        if district.casefold() in non_district_values or (
            state and district.casefold() == state.casefold()
        ):
            district = ""
        parts = []
        for value in (settlement, area, district, state):
            if value and value not in parts:
                parts.append(value)
        name = ", ".join(parts) or ", ".join(
            part.strip() for part in str(display_name or "").split(",")[:3] if part.strip()
        ) or f"Near {fallback_state}"
        return {
            "name": name, "settlement": settlement, "area": area,
            "district": district, "state": state, "postcode": postcode
        }

    def has_locality(result):
        # State-only fallback is not a successful reverse-geocoding result.
        return bool(result.get("settlement") or result.get("area") or result.get("district") or result.get("postcode"))

    result = None
    with LOCATION_GEOCODE_LOCK:
        cached = LOCATION_NAME_CACHE.get(cache_key)
        if cached and cached.get("postcode"):
            return cached
        if cached and result is None:
            result = dict(cached)

        # Preferred provider: BigDataCloud's server-side reverse-geocoding API.
        # The API key belongs in Render Environment, never in source control.
        api_key = os.getenv("BIGDATACLOUD_API_KEY", "").strip()
        if api_key and result is None:
            try:
                response = HTTP.get(
                    "https://api-bdc.net/data/reverse-geocode",
                    params={
                        "latitude": float(lat),
                        "longitude": float(lon),
                        "localityLanguage": "en",
                        "key": api_key
                    },
                    headers={"Accept": "application/json", "User-Agent": "LandslideGuard-NER/1.0"},
                    timeout=(4, 8)
                )
                response.raise_for_status()
                payload = response.json()
                result = normalize(
                    settlement=payload.get("locality") or payload.get("city"),
                    area=payload.get("locality") if payload.get("city") and payload.get("locality") != payload.get("city") else "",
                    district=next((
                        item.get("name", "")
                        for item in reversed(payload.get("localityInfo", {}).get("administrative", []))
                        if isinstance(item, dict)
                        and item.get("name")
                        and str(item.get("name")).strip().casefold() not in {
                            "india", "ind", "in",
                            str(payload.get("principalSubdivision") or fallback_state or "").strip().casefold()
                        }
                    ), "") if isinstance(payload.get("localityInfo", {}).get("administrative"), list) else "",
                    state=payload.get("principalSubdivision") or fallback_state,
                    postcode=payload.get("postcode")
                )
                if not has_locality(result):
                    result = None
            except Exception as provider_error:
                print("BIGDATACLOUD REVERSE GEOCODING FAILED:", repr(provider_error))

        # OSM Nominatim fallback. Respect its public-service rate limit.
        if result is None or not result.get("postcode"):
            try:
                wait_for_slot = 1.05 - (time.time() - NOMINATIM_LAST_REQUEST)
                if wait_for_slot > 0:
                    time.sleep(wait_for_slot)
                response = HTTP.get(
                    "https://nominatim.openstreetmap.org/reverse",
                    params={
                        "lat": float(lat), "lon": float(lon),
                        "format": "jsonv2", "zoom": 18, "addressdetails": 1
                    },
                    headers={
                        "User-Agent": "LandslideGuard-NER/1.0 (regional landslide susceptibility research dashboard)",
                        "Accept": "application/json"
                    },
                    timeout=(4, 8)
                )
                NOMINATIM_LAST_REQUEST = time.time()
                response.raise_for_status()
                payload = response.json()
                address = payload.get("address", {})
                osm_result = normalize(
                    settlement=(
                        address.get("village") or address.get("town") or address.get("city")
                        or address.get("hamlet") or address.get("locality")
                        or address.get("municipality") or address.get("name")
                    ),
                    area=(
                        address.get("neighbourhood") or address.get("suburb")
                        or address.get("quarter") or address.get("residential")
                    ),
                    district=(
                        address.get("state_district") or address.get("county")
                        or address.get("district")
                    ),
                    state=address.get("state") or fallback_state,
                    postcode=address.get("postcode"),
                    display_name=payload.get("display_name", "")
                )
                if result:
                    # Preserve BigDataCloud's locality; fill only missing fields.
                    if not result.get("postcode"):
                        result["postcode"] = osm_result.get("postcode", "")
                    for field in ("settlement", "area", "district"):
                        if not result.get(field):
                            result[field] = osm_result.get(field, "")
                    if not result.get("name") or result["name"].startswith("Near "):
                        result["name"] = osm_result.get("name", result.get("name", ""))
                elif has_locality(osm_result):
                    result = osm_result
            except Exception as provider_error:
                print("NOMINATIM REVERSE GEOCODING FAILED:", repr(provider_error))

        # Photon fallback. Its properties differ from Nominatim's address schema.
        if result is None or not result.get("postcode"):
            try:
                response = HTTP.get(
                    "https://photon.komoot.io/reverse/",
                    params={"lat": float(lat), "lon": float(lon), "limit": 1},
                    headers={"User-Agent": "LandslideGuard-NER/1.0", "Accept": "application/geo+json"},
                    timeout=(4, 8)
                )
                response.raise_for_status()
                features = response.json().get("features", [])
                if features:
                    props = features[0].get("properties", {})
                    photon_result = normalize(
                        settlement=(
                            props.get("locality") or props.get("village") or props.get("town")
                            or props.get("city") or props.get("hamlet") or props.get("name")
                        ),
                        area=props.get("suburb") or props.get("district"),
                        district=props.get("county") or props.get("district"),
                        state=props.get("state") or fallback_state,
                        postcode=props.get("postcode"),
                        display_name=props.get("name", "")
                    )
                    if result:
                        if not result.get("postcode"):
                            result["postcode"] = photon_result.get("postcode", "")
                        for field in ("settlement", "area", "district"):
                            if not result.get(field):
                                result[field] = photon_result.get(field, "")
                        if (not result.get("name") or result["name"].startswith("Near ")) and has_locality(photon_result):
                            result["name"] = photon_result.get("name", result.get("name", ""))
                    elif has_locality(photon_result):
                        result = photon_result
            except Exception as provider_error:
                print("PHOTON REVERSE GEOCODING FAILED:", repr(provider_error))

        if result and has_locality(result):
            LOCATION_NAME_CACHE[cache_key] = result
            if len(LOCATION_NAME_CACHE) > 2048:
                LOCATION_NAME_CACHE.pop(next(iter(LOCATION_NAME_CACHE)))
            return result

        # Do not persist a miss: retry on the next 5-minute live-location refresh.
        print("REVERSE GEOCODING INCOMPLETE:", round(float(lat), 5), round(float(lon), 5))
        return {
            "name": f"Near {fallback_state}", "settlement": "",
            "area": "", "district": "", "state": fallback_state or "",
            "postcode": ""
        }



@app.route("/location-details", methods=["GET"])
def location_details():
    """Return reverse-geocoded locality details for a selected map coordinate."""
    try:
        lat = float(request.args.get("lat", ""))
        lon = float(request.args.get("lon", ""))
        if not (
            np.isfinite(lat) and np.isfinite(lon)
            and -90 <= lat <= 90 and -180 <= lon <= 180
        ):
            return jsonify({"error": "Valid latitude and longitude are required."}), 400

        supported, detected_state = is_supported_location(lat, lon)
        supplied_state = str(request.args.get("state", "")).strip()
        state = detected_state or supplied_state
        if not supported and not supplied_state:
            return jsonify({
                "state": "", "settlement": "", "area": "",
                "district": "", "postcode": "", "name": "Location outside supported region"
            }), 200

        details = reverse_location_name(lat, lon, state)
        return jsonify({
            "name": details.get("name") or f"Near {state}",
            "settlement": details.get("settlement", ""),
            "area": details.get("area", ""),
            "district": details.get("district", ""),
            "state": details.get("state") or state,
            "postcode": details.get("postcode", "")
        })
    except (TypeError, ValueError):
        return jsonify({"error": "Invalid coordinate values."}), 400
    except Exception as exc:
        print("SELECTED LOCATION DETAILS ERROR:", repr(exc))
        return jsonify({"error": "Location details are temporarily unavailable."}), 503


# ============================================================
# DYNAMIC DASHBOARD RISK LOCATIONS
# ============================================================

@app.route("/live-risk-locations", methods=["GET"])
def live_risk_locations():
    """
    Build a balanced live overview: one stable reference site plus two
    rainfall/susceptibility-ranked dynamic sites per supported state.
    Candidate coordinates always come from the environmental dataset.
    """
    now = time.time()
    cached = LIVE_RISK_LOCATIONS_CACHE.get("data")
    if cached and now - LIVE_RISK_LOCATIONS_CACHE.get("time", 0) < LIVE_RISK_LOCATIONS_CACHE_TTL:
        response_data = dict(cached)
        response_data["cached"] = True
        return jsonify(response_data)

    if model is None or environment_data is None or environment_data.empty:
        return jsonify({"locations": [], "error": "Prediction service is not ready."}), 503

    try:
        def distance_km(a, b):
            lat1, lon1 = np.radians(a)
            lat2, lon2 = np.radians(b)
            dlat, dlon = lat2 - lat1, lon2 - lon1
            h = np.sin(dlat / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin(dlon / 2) ** 2
            return float(6371.0 * 2 * np.arcsin(np.sqrt(np.clip(h, 0, 1))))

        # Candidate grid is sampled for bounded API and CPU use. A stable
        # reference site is retained in each state; dynamic sites are selected
        # from a wider spatially distributed candidate pool on every refresh.
        grid = environment_data[["latitude", "longitude"] + STATIC_FEATURES].copy()
        grid = grid.replace([np.inf, -np.inf], np.nan).dropna()
        stride = max(1, int(np.ceil(len(grid) / 12000)))
        grid = grid.iloc[::stride]
        points_by_state = {state: [] for state in SUPPORTED_STATES}
        for row in grid.itertuples(index=False):
            lat, lon = float(row.latitude), float(row.longitude)
            supported, state = is_supported_location(lat, lon)
            if supported and state in points_by_state:
                points_by_state[state].append((lat, lon))

        candidates = []
        stable_keys = set()
        for state in sorted(SUPPORTED_STATES):
            available = points_by_state.get(state, [])
            if not available:
                print("LIVE RISK: no environmental grid points for state", state)
                continue

            # Stable reference: point nearest the state's dataset centroid.
            centre = (
                sum(p[0] for p in available) / len(available),
                sum(p[1] for p in available) / len(available)
            )
            stable = min(available, key=lambda p: distance_km(p, centre))
            pool = [stable]
            # Build a geographically spread candidate pool (not just the
            # same three hard-coded/central locations on every refresh).
            while len(pool) < min(8, len(available)):
                remaining = [p for p in available if p not in pool]
                if not remaining:
                    break
                next_point = max(
                    remaining,
                    key=lambda p: min(distance_km(p, chosen) for chosen in pool)
                )
                if min(distance_km(next_point, chosen) for chosen in pool) < 8.0:
                    break
                pool.append(next_point)

            stable_key = (state, round(stable[0], 5), round(stable[1], 5))
            stable_keys.add(stable_key)
            for index, (lat, lon) in enumerate(pool):
                candidates.append({
                    "state": state,
                    "latitude": lat,
                    "longitude": lon,
                    "site_type": "reference" if index == 0 else "dynamic_candidate",
                    "candidate_index": index
                })

        if not candidates:
            raise RuntimeError("No supported environmental reference points were found.")

        params = {
            "latitude": ",".join(str(point["latitude"]) for point in candidates),
            "longitude": ",".join(str(point["longitude"]) for point in candidates),
            "current": "rain,precipitation",
            "hourly": "rain",
            "past_hours": 168,
            "forecast_hours": 1,
            "timezone": "auto",
            "cell_selection": "land"
        }
        response = HTTP.get(OPEN_METEO_URL, params=params, timeout=(5, 25))
        response.raise_for_status()
        weather_payload = response.json()
        if isinstance(weather_payload, dict):
            weather_payload = [weather_payload]
        if not isinstance(weather_payload, list) or len(weather_payload) != len(candidates):
            raise RuntimeError("Open-Meteo returned an incomplete location batch.")

        scored_by_state = {state: [] for state in SUPPORTED_STATES}
        for point, weather_item in zip(candidates, weather_payload):
            weather = _parse_open_meteo_response(weather_item)
            row = nearest_environment(point["latitude"], point["longitude"])
            values = [
                float(row["elevation"]), float(row["slope"]), float(row["aspect"]),
                float(row["annual_rainfall"]), float(row["soil_clay"]),
                float(row["soil_sand"]), float(row["soil_ph"]),
                float(weather["rainfall_24h"]), float(weather["rainfall_3day"]),
                float(weather["rainfall_7day"])
            ]
            if not np.all(np.isfinite(values)):
                continue
            probabilities = model.predict_proba(pd.DataFrame([values], columns=FEATURES))
            classes = list(getattr(model, "classes_", []))
            positive_index = classes.index(1) if 1 in classes else 1
            if probabilities.shape[1] <= positive_index:
                continue
            risk = float(np.clip(probabilities[0][positive_index] * 100.0, 0.0, 100.0))

            hourly = (weather_item.get("hourly") or {}).get("rain") or []
            hourly = np.nan_to_num(np.asarray(hourly, dtype=float), nan=0.0, posinf=0.0, neginf=0.0)
            recent_24 = float(np.sum(hourly[-24:])) if len(hourly) >= 24 else weather["rainfall_24h"]
            previous_24 = float(np.sum(hourly[-48:-24])) if len(hourly) >= 48 else recent_24
            rainfall_change = recent_24 - previous_24
            rainfall_acceleration = max(-100.0, min(100.0, rainfall_change))

            level, css_level, _summary = risk_info(risk)
            scored_by_state[point["state"]].append({
                **point,
                "risk": round(risk, 2),
                "level": level,
                "css_level": css_level,
                "rainfall_24h": weather["rainfall_24h"],
                "rainfall_3day": weather["rainfall_3day"],
                "rainfall_7day": weather["rainfall_7day"],
                "current_precipitation": weather["current_precipitation"],
                "rainfall_change_24h": round(rainfall_change, 2),
                # Selection priority only; the displayed model risk remains
                # the actual Random Forest probability, not this ranking score.
                "selection_priority": round(risk * 0.75 + max(0.0, rainfall_acceleration) * 0.25, 2)
            })

        selected_locations = []
        for state in sorted(SUPPORTED_STATES):
            sites = scored_by_state.get(state, [])
            if not sites:
                continue
            reference = next((site for site in sites if site["site_type"] == "reference"), None)
            dynamic = sorted(
                (site for site in sites if site["site_type"] != "reference"),
                key=lambda site: site["selection_priority"],
                reverse=True
            )
            chosen = []
            if reference:
                reference["site_type"] = "stable_reference"
                chosen.append(reference)

            # Pick up to two high-priority dynamic sites while enforcing a
            # minimum separation from the reference and from one another.
            for site in dynamic:
                if len(chosen) >= 3:
                    break
                if all(distance_km(
                    (site["latitude"], site["longitude"]),
                    (other["latitude"], other["longitude"])
                ) >= 12.0 for other in chosen):
                    site["site_type"] = "dynamic"
                    chosen.append(site)

            # If the grid is very sparse, retain the best distinct candidates
            # rather than dropping the state's coverage entirely.
            for site in dynamic:
                if len(chosen) >= min(3, len(sites)):
                    break
                if site not in chosen and all(distance_km(
                    (site["latitude"], site["longitude"]),
                    (other["latitude"], other["longitude"])
                ) >= 4.0 for other in chosen):
                    site["site_type"] = "dynamic"
                    chosen.append(site)

            for site in chosen:
                site.pop("candidate_index", None)
                site.pop("selection_priority", None)
                place = reverse_location_name(site["latitude"], site["longitude"], state)
                site["name"] = place["name"]
                site["settlement"] = place["settlement"]
                site["area"] = place["area"]
                site["district"] = place["district"]
                site["postcode"] = place["postcode"]
                selected_locations.append(site)

        if not selected_locations:
            raise RuntimeError("No live model-scored locations were produced.")

        selected_locations.sort(key=lambda item: (item["state"], item["site_type"] != "stable_reference", -item["risk"]))
        result = {
            "locations": selected_locations,
            "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "source": "Open-Meteo recent rainfall + LandslideGuard Random Forest + environmental grid",
            "refresh_minutes": 5,
            "site_count": len(selected_locations),
            "states_covered": sorted({site["state"] for site in selected_locations}),
            "note": "One stable reference and up to two dynamically ranked sites per state. Model estimates, not confirmed landslide events or official warnings."
        }
        LIVE_RISK_LOCATIONS_CACHE["time"] = time.time()
        LIVE_RISK_LOCATIONS_CACHE["data"] = result
        return jsonify(result)

    except Exception as exc:
        print("LIVE DASHBOARD RISK LOCATIONS ERROR:", repr(exc))
        if cached:
            stale = dict(cached)
            stale["stale"] = True
            stale["error"] = "Live refresh temporarily unavailable; showing the last successful update."
            return jsonify(stale), 200
        return jsonify({
            "locations": [],
            "error": "Live overview is temporarily unavailable. Please retry later."
        }), 503


# HISTORICAL MODEL-SCORE OVERLAY
# ============================================================

@app.route("/susceptibility-samples", methods=["GET"])
def susceptibility_samples():
    """
    Return Random Forest scores for the project's historical dynamic
    dataset rows. These are sample locations under their recorded
    rainfall conditions, not a live forecast or a continuous regional map.
    """
    now = time.time()
    cached = SUSCEPTIBILITY_SAMPLES_CACHE.get("data")
    if cached and now - SUSCEPTIBILITY_SAMPLES_CACHE.get("time", 0) < SUSCEPTIBILITY_SAMPLES_CACHE_TTL:
        return jsonify(cached)

    if model is None or not DYNAMIC_DATASET_PATH.exists():
        return jsonify({"type": "FeatureCollection", "features": [], "error": "Historical model samples are unavailable."}), 503

    try:
        sample_data = pd.read_csv(DYNAMIC_DATASET_PATH)
        required = ["latitude", "longitude"] + FEATURES
        missing = [column for column in required if column not in sample_data.columns]
        if missing:
            raise ValueError("Historical dataset is missing required model features: " + ", ".join(missing))

        for column in required:
            sample_data[column] = pd.to_numeric(sample_data[column], errors="coerce")
        sample_data = sample_data.dropna(subset=required).copy()
        sample_data = sample_data[
            sample_data["latitude"].between(20.0, 30.0)
            & sample_data["longitude"].between(85.0, 98.0)
        ]

        if sample_data.empty:
            raise ValueError("No usable Northeast India historical samples were found.")

        probabilities = model.predict_proba(sample_data[FEATURES])
        classes = list(getattr(model, "classes_", []))
        positive_index = classes.index(1) if 1 in classes else 1
        if probabilities.shape[1] <= positive_index:
            raise RuntimeError("The model does not expose a positive-class probability.")

        risks = np.clip(probabilities[:, positive_index] * 100.0, 0.0, 100.0)
        features = []
        for row, risk in zip(sample_data.itertuples(index=False), risks):
            supported, state = is_supported_location(row.latitude, row.longitude)
            if not supported:
                continue
            risk_value = round(float(risk), 1)
            level, css_level, _summary = risk_info(risk_value)
            features.append({
                "type": "Feature",
                "geometry": {
                    "type": "Point",
                    "coordinates": [float(row.longitude), float(row.latitude)]
                },
                "properties": {
                    "risk": risk_value,
                    "level": level,
                    "css_level": css_level,
                    "state": state,
                    "rainfall_24h": round(float(row.rainfall_24h), 1),
                    "rainfall_3day": round(float(row.rainfall_3day), 1),
                    "rainfall_7day": round(float(row.rainfall_7day), 1),
                    "event_date": str(getattr(row, "event_date", "Historical sample"))
                }
            })

        result = {
            "type": "FeatureCollection",
            "features": features,
            "sample_count": len(features),
            "source": "ner_dataset_dynamic.csv + LandslideGuard Random Forest",
            "note": "Historical model scores using recorded sample rainfall; not live conditions, a continuous susceptibility surface, confirmed landslides, or official warnings."
        }
        SUSCEPTIBILITY_SAMPLES_CACHE["time"] = time.time()
        SUSCEPTIBILITY_SAMPLES_CACHE["data"] = result
        return jsonify(result)

    except Exception as exc:
        print("SUSCEPTIBILITY SAMPLE OVERLAY ERROR:", repr(exc))
        if cached:
            return jsonify(cached), 200
        return jsonify({
            "type": "FeatureCollection",
            "features": [],
            "error": "Historical model overlay is temporarily unavailable."
        }), 503


# ============================================================
# ============================================================
# FEEDBACK & CONTRIBUTIONS
# ============================================================

@app.route("/feedback")
def feedback():
    return render_template("feedback.html")


# ============================================================
# START APPLICATION
# ============================================================

load_project()


if __name__ == "__main__":

    app.run(

        host="0.0.0.0",

        port=2005,

        debug=False,

        threaded=True

    )

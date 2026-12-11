// ============================================================
// GLOBAL LANDSLIDEGUARD
// FINAL CORRECTED FRONTEND JAVASCRIPT
// ============================================================
//
// IMPORTANT:
// 1. This keeps the existing NER map, boundary, search, prediction,
//    risk gauge, environment data, alerts, modal and mobile navbar.
// 2. LIVE RAINFALL IS NOW REQUESTED FROM THE BROWSER.
// 3. The browser sends rainfall_24h / rainfall_3day / rainfall_7day
//    to Flask in the /predict request.
// 4. This avoids Render -> Open-Meteo 429 problems.
//
// ============================================================


// ============================================================
// MAP
// ============================================================

const map = L.map("map", {
    worldCopyJump: true,
    preferCanvas: true
}).setView([25.5, 93.5], 6);


// ============================================================
// OPENSTREETMAP
// ============================================================

const baseMapLayer = L.tileLayer(
    "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
    {
        maxZoom: 17,
        attribution: 'Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, <a href="https://viewfinderpanoramas.org">SRTM</a> | Map style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a>'
    }
);

const streetMapLayer = L.tileLayer(
    "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap contributors"
    }
);

const topographicMapLayer = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
    {
        maxZoom: 19,
        attribution: "Tiles &copy; Esri — Sources: Esri, HERE, Garmin, USGS, Intermap, INCREMENT P, NRCan, METI, and the GIS User Community"
    }
);

// Terrain relief and contour lines are supplied by OpenTopoMap.
baseMapLayer.on("tileload", event => {
    if (event.tile) {
        event.tile.alt = "Topographic terrain map of Northeast India with relief shading and contour lines";
    }
});
streetMapLayer.on("tileload", event => {
    if (event.tile) {
        event.tile.alt = "OpenStreetMap street map tile showing geographic features in Northeast India";
    }
});
topographicMapLayer.on("tileload", event => {
    if (event.tile) {
        event.tile.alt = "Esri topographic map showing terrain, roads, water and place names in Northeast India";
    }
});

baseMapLayer.addTo(map);


// ============================================================
// DOM HELPER
// ============================================================

const $ = id => document.getElementById(id);


// ============================================================
// DOM ELEMENTS
// ============================================================

const input = $("location-search");
const searchBtn = $("search-button");
const status = $("search-status");

const nameEl = $("location-name");
const stateEl = $("state-name");
const latEl = $("latitude");
const lonEl = $("longitude");
const localityEl = $("locality-name");
const districtEl = $("district-name");
const postcodeEl = $("postcode-name");


const riskEl = $("risk-value");
const levelEl = $("risk-level");
const gauge = $("gauge");

const warningEl = $("warning");
const titleEl = $("analysis-title");
const textEl = $("analysis-text");
const reasonsEl = $("reasons");



async function loadSelectedLocationDetails(lat, lon, state = null) {
    setText(localityEl, "Finding locality...");
    setText(districtEl, "Finding district...");
    setText(postcodeEl, "Checking PIN code...");

    try {
        const params = new URLSearchParams({
            lat: String(Number(lat)),
            lon: String(Number(lon))
        });
        if (state) params.set("state", state);

        const response = await fetch(`/location-details?${params.toString()}`, {
            method: "GET",
            headers: { "Accept": "application/json" },
            cache: "no-store"
        });
        const details = await response.json();
        if (!response.ok) throw new Error(details.error || "Location details unavailable.");

        const locality = [details.settlement, details.area]
            .filter((value, index, values) => value && values.indexOf(value) === index)
            .join(", ");
        setText(localityEl, locality || "Not available from map data");
        setText(districtEl, details.district || "Not available from map data");
        setText(postcodeEl, details.postcode || "Not available from map data");
        if (details.state) setText(stateEl, details.state);
        if (details.name && !String(details.name).startsWith("Near ")) {
            setText(nameEl, details.name);
        }
    } catch (error) {
        console.warn("Selected location details unavailable:", error);
        setText(localityEl, "Temporarily unavailable");
        setText(districtEl, "Temporarily unavailable");
        setText(postcodeEl, "Temporarily unavailable");
    }
}

// ============================================================
// ENVIRONMENT ELEMENTS
// ============================================================

const envElevation = $("env-elevation");
const envSlope = $("env-slope");
const envAspect = $("env-aspect");
const envRainfall = $("env-rainfall");
const envClay = $("env-clay");
const envSand = $("env-sand");
const envPh = $("env-ph");


// ============================================================
// DYNAMIC RAINFALL ELEMENTS
// ============================================================

const rainfall24h = $("dynamic-rainfall-24h");
const rainfall3day = $("dynamic-rainfall-3day");
const rainfall7day = $("dynamic-rainfall-7day");


// ============================================================
// VARIABLES
// ============================================================

let marker = null;
let regionLayer = null;
let regionReady = false;
let predictionInProgress = false;

let liveRiskLayer = L.layerGroup().addTo(map);
let susceptibilitySampleLayer = L.layerGroup();
let mapLayerControl = null;
let susceptibilityOverlayLoaded = false;
// Force the existing live risk markers onto SVG even when the base map uses Canvas.
const liveRiskSvgRenderer = L.svg({ padding: 0.5 });
let liveRiskRefreshTimer = null;
let liveRiskRequestInProgress = false;

// On phones, place the overview tiles and workflow after the entire
// assessment column. Restore their original map-column position on desktop.
function arrangeMobileDashboardSections() {
    const grid = document.querySelector(".grid");
    const mapColumn = document.getElementById("lg-map-column");
    const aside = grid?.querySelector(":scope > aside");
    const stats = mapColumn?.querySelector(":scope > .stats");
    const workflow = mapColumn?.querySelector(":scope > .workflow");
    if (!grid || !mapColumn || !aside || !stats || !workflow) return;

    if (window.matchMedia("(max-width: 700px)").matches) {
        grid.append(stats, workflow);
    } else {
        mapColumn.append(stats, workflow);
    }
}

window.addEventListener("DOMContentLoaded", () => {
    arrangeMobileDashboardSections();
    window.addEventListener("resize", arrangeMobileDashboardSections, { passive: true });
});



// ============================================================
// BROWSER WEATHER CACHE
// ============================================================
//
// Render was receiving HTTP 429 from Open-Meteo.
// Therefore rainfall is requested by the user's browser.
//
// Cache:
// 5 minutes for the same coordinate.
//
// Minimum request interval:
// about 1.1 seconds to avoid unnecessary repeated requests.
//

const BROWSER_WEATHER_CACHE = new Map();

const BROWSER_WEATHER_CACHE_TTL =
    5 * 60 * 1000;

let lastBrowserWeatherRequest = 0;


// ============================================================
// SUPPORTED NORTHEAST STATES
// ============================================================

const NORTHEAST_STATES = [
    "Arunachal Pradesh",
    "Assam",
    "Manipur",
    "Meghalaya",
    "Mizoram",
    "Nagaland",
    "Sikkim",
    "Tripura"
];


// ============================================================
// NORMALIZE STATE NAME
// ============================================================

function normalizeStateName(name) {

    return String(name || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ");

}


// ============================================================
// SUPPORTED NORMALIZED STATES
// ============================================================

const SUPPORTED_STATE_NAMES =
    NORTHEAST_STATES.map(
        normalizeStateName
    );


// ============================================================
// GET STATE NAME FROM GEOJSON
// ============================================================

function getFeatureStateName(feature) {

    const properties =
        feature && feature.properties
            ? feature.properties
            : {};

    const possibleKeys = [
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
        "NAME",
        "admin1Name",
        "province",
        "region"
    ];

    for (const key of possibleKeys) {

        const value = properties[key];

        if (
            value !== undefined &&
            value !== null &&
            String(value).trim() !== ""
        ) {
            return String(value).trim();
        }

    }

    for (const key of Object.keys(properties)) {

        const value =
            String(properties[key] ?? "").trim();

        if (
            value &&
            SUPPORTED_STATE_NAMES.includes(
                normalizeStateName(value)
            )
        ) {
            return value;
        }

    }

    return "";

}


// ============================================================
// STATUS
// ============================================================

function setStatus(message) {

    if (status) {
        status.textContent = message;
    }

    console.log(message);

}


// ============================================================
// SAFE TEXT
// ============================================================

function setText(element, value) {

    if (element) {
        element.textContent =
            value === undefined || value === null
                ? "--"
                : value;
    }

}


// ============================================================
// RESET ENVIRONMENT
// ============================================================

function resetEnvironment() {

    setText(envElevation, "--");
    setText(envSlope, "--");
    setText(envAspect, "--");
    setText(envRainfall, "--");
    setText(envClay, "--");
    setText(envSand, "--");
    setText(envPh, "--");

    setText(rainfall24h, "--");
    setText(rainfall3day, "--");
    setText(rainfall7day, "--");

}


// ============================================================
// UPDATE ENVIRONMENT
// ============================================================

function updateEnvironment(environment) {

    if (!environment) {
        resetEnvironment();
        return;
    }

    setText(
        envElevation,
        environment.elevation ?? "--"
    );

    setText(
        envSlope,
        environment.slope ?? "--"
    );

    setText(
        envAspect,
        environment.aspect ?? "--"
    );

    setText(
        envRainfall,
        environment.annual_rainfall ?? "--"
    );

    setText(
        envClay,
        environment.soil_clay ?? "--"
    );

    setText(
        envSand,
        environment.soil_sand ?? "--"
    );

    setText(
        envPh,
        environment.soil_ph ?? "--"
    );

    setText(
        rainfall24h,
        environment.rainfall_24h ?? "--"
    );

    setText(
        rainfall3day,
        environment.rainfall_3day ?? "--"
    );

    setText(
        rainfall7day,
        environment.rainfall_7day ?? "--"
    );

}


// ============================================================
// LOAD NORTHEAST INDIA BOUNDARIES
// ============================================================

async function loadRegion() {

    try {

        setStatus(
            "Loading Northeast India boundaries..."
        );

        const response =
            await fetch(
                "/ner-states",
                {
                    method: "GET",
                    cache: "default",
                    headers: {
                        "Accept":
                            "application/geo+json, application/json"
                    }
                }
            );

        if (!response.ok) {

            throw new Error(
                `NER boundary request failed: HTTP ${response.status}`
            );

        }

        const geo =
            await response.json();

        if (
            !geo ||
            geo.type !== "FeatureCollection" ||
            !Array.isArray(geo.features)
        ) {

            throw new Error(
                "Invalid NER GeoJSON received from Flask."
            );

        }

        if (geo.features.length === 0) {

            throw new Error(
                "No Northeast India boundaries were returned."
            );

        }

        console.log(
            "NER features received:",
            geo.features.length
        );

        if (regionLayer) {

            map.removeLayer(regionLayer);
            regionLayer = null;

        }

        regionLayer =
            L.geoJSON(
                geo,
                {

                    interactive: true,

                    style: function () {

                        return {
                            color: "#20dff2",
                            weight: 4,
                            opacity: 1,
                            fillColor: "#20dff2",
                            fillOpacity: 0.10,
                            lineCap: "round",
                            lineJoin: "round"
                        };

                    },

                    onEachFeature:
                        function (feature, layer) {

                            const stateName =
                                getFeatureStateName(
                                    feature
                                );

                            layer.stateName =
                                stateName;

                            if (stateName) {

                                layer.bindTooltip(
                                    stateName,
                                    {
                                        sticky: true,
                                        direction: "top"
                                    }
                                );

                            }

                            layer.on(
                                "mouseover",
                                function () {

                                    layer.setStyle({
                                        color: "#ffffff",
                                        weight: 5,
                                        opacity: 1,
                                        fillColor: "#20dff2",
                                        fillOpacity: 0.20
                                    });

                                    layer.bringToFront();

                                }
                            );

                            layer.on(
                                "mouseout",
                                function () {

                                    if (regionLayer) {
                                        regionLayer.resetStyle(
                                            layer
                                        );
                                    }

                                }
                            );

                            // ------------------------------------------------
                            // CLICKING A STATE
                            // ------------------------------------------------

                            layer.on(
                                "click",
                                function (event) {

                                    L.DomEvent.stopPropagation(
                                        event
                                    );

                                    const lat =
                                        event.latlng.lat;

                                    const lon =
                                        event.latlng.lng;

                                    selectLocation(
                                        lat,
                                        lon,
                                        stateName
                                    );

                                }
                            );

                        }

                }
            );

        regionLayer.addTo(map);

        regionReady = true;

        // Recalculate the map viewport, then frame all eight
        // Northeast state boundaries so they are visible on load.
        map.invalidateSize(true);

        const regionBounds = regionLayer.getBounds();

        if (regionBounds.isValid()) {
            map.fitBounds(
                regionBounds,
                {
                    padding: [24, 24],
                    maxZoom: 7,
                    animate: false
                }
            );
        }

        regionLayer.bringToFront();

        const matchedStates = [];

        regionLayer.eachLayer(
            function (layer) {

                if (layer.stateName) {
                    matchedStates.push(
                        layer.stateName
                    );
                }

            }
        );

        console.log(
            "Matched boundary states:",
            matchedStates
        );

        console.log(
            "Matched boundary state count:",
            matchedStates.length
        );

        setStatus(
            "Northeast India boundaries loaded."
        );

        setTimeout(
            function () {

                map.invalidateSize(true);

                if (regionLayer) {
                    regionLayer.bringToFront();
                }

            },
            250
        );

        setTimeout(
            function () {

                map.invalidateSize(true);

                if (regionLayer) {
                    regionLayer.bringToFront();
                }

            },
            1000
        );

    } catch (error) {

        regionReady = false;

        console.error(
            "Boundary loading error:",
            error
        );

        setStatus(
            "⚠ Northeast India boundaries could not be loaded."
        );

    }

}


// ============================================================
// GET STATE FROM MAP POINT
// ============================================================

function getStateFromPoint(lat, lon) {

    if (!regionLayer) {
        return null;
    }

    let foundState = null;

    regionLayer.eachLayer(
        function (layer) {

            if (
                foundState ||
                !layer.getBounds ||
                !layer.stateName
            ) {
                return;
            }

            const bounds =
                layer.getBounds();

            if (
                bounds &&
                bounds.isValid() &&
                bounds.contains([lat, lon])
            ) {

                foundState =
                    layer.stateName;

            }

        }
    );

    return foundState;

}


// ============================================================
// PREDICTION LOADER
// ============================================================

let predictionLoaderScrollY = 0;
let predictionLoaderOpen = false;

function showPredictionLoader() {
    const loader = document.getElementById("prediction-loader");
    if (!loader) return;

    if (!predictionLoaderOpen) {
        predictionLoaderScrollY = window.scrollY || window.pageYOffset || 0;
        predictionLoaderOpen = true;
        document.body.classList.add("prediction-loading");
        document.documentElement.classList.add("prediction-loading");
        document.body.style.top = `-${predictionLoaderScrollY}px`;
    }

    loader.classList.add("active");
    loader.setAttribute("aria-hidden", "false");
}

function hidePredictionLoader() {
    const loader = document.getElementById("prediction-loader");
    if (loader) {
        loader.classList.remove("active");
        loader.setAttribute("aria-hidden", "true");
    }

    if (predictionLoaderOpen) {
        document.body.classList.remove("prediction-loading");
        document.documentElement.classList.remove("prediction-loading");
        document.body.style.top = "";
        predictionLoaderOpen = false;
        window.scrollTo(0, predictionLoaderScrollY);
    }
}


// ============================================================
// LOADING UI
// ============================================================

function loading() {

    setText(
        riskEl,
        "..."
    );

    if (gauge) {

        gauge.style.background =
            "rgba(255,255,255,.07)";

    }

    setText(
        levelEl,
        "ANALYZING"
    );

    if (levelEl) {
        levelEl.className = "neutral";
    }

    setText(
        warningEl,
        "ANALYZING LOCATION"
    );

    if (warningEl) {
        warningEl.className =
            "warning warning-neutral";
    }

    setText(
        titleEl,
        "AI is analyzing this location"
    );

    setText(
        textEl,
        "Retrieving environmental data and live rainfall for the Random Forest prediction..."
    );

    if (reasonsEl) {
        reasonsEl.innerHTML = "";
    }

    resetEnvironment();

}


// ============================================================
// GAUGE UPDATE
// ============================================================

function gaugeUpdate(risk) {

    const value =
        Math.max(
            0,
            Math.min(
                100,
                Number(risk) || 0
            )
        );

    const degrees =
        value * 3.6;

    let color =
        "#27e5b8";

    if (value >= 70) {

        color =
            "#ff6575";

    } else if (value >= 40) {

        color =
            "#ffc857";

    }

    if (gauge) {

        gauge.style.background =
            `conic-gradient(
                ${color} ${degrees}deg,
                rgba(255,255,255,.07) ${degrees}deg
            )`;

    }

}


// ============================================================
// SHOW UNSUPPORTED LOCATION
// ============================================================

function showUnsupported(state) {

    setText(
        riskEl,
        "--"
    );

    if (gauge) {

        gauge.style.background =
            "conic-gradient(" +
            "#ff6575 0deg, " +
            "rgba(255,255,255,.07) 0deg)";

    }

    setText(
        levelEl,
        "UNSUPPORTED REGION"
    );

    if (levelEl) {
        levelEl.className = "neutral";
    }

    setText(
        warningEl,
        "LOCATION NOT SUPPORTED"
    );

    if (warningEl) {
        warningEl.className =
            "warning warning-high";
    }

    setText(
        titleEl,
        "Northeast India only"
    );

    setText(
        textEl,
        state
            ? `Selected location is in ${state}, which is outside the supported model region.`
            : "This location is outside the supported Northeast India model region."
    );

    if (reasonsEl) {

        reasonsEl.innerHTML = "";

        const reason1 =
            document.createElement(
                "div"
            );

        reason1.className =
            "reason";

        reason1.textContent =
            "📍 Prediction is available only for Northeast India.";

        reasonsEl.appendChild(
            reason1
        );

        const reason2 =
            document.createElement(
                "div"
            );

        reason2.className =
            "reason";

        reason2.textContent =
            "Supported: Arunachal Pradesh, Assam, Manipur, Meghalaya, Mizoram, Nagaland, Sikkim and Tripura.";

        reasonsEl.appendChild(
            reason2
        );

    }

    resetEnvironment();

    setStatus(
        "⚠ Location is outside the supported Northeast India model region."
    );

}


// ============================================================
// BROWSER-SIDE OPEN-METEO
// ============================================================
//
// THIS IS THE IMPORTANT FIX FOR RENDER.
//
// Browser:
//     ↓
// Open-Meteo
//     ↓
// rainfall_24h / rainfall_3day / rainfall_7day
//     ↓
// Render Flask /predict
//     ↓
// Random Forest
//
// Render itself no longer needs to contact Open-Meteo
// for dashboard predictions.
//

async function getBrowserRainfall(lat, lon) {

    const numericLat =
        Number(lat);

    const numericLon =
        Number(lon);

    if (
        !Number.isFinite(numericLat) ||
        !Number.isFinite(numericLon)
    ) {

        throw new Error(
            "Invalid coordinates for rainfall request."
        );

    }

    const key =
        `${numericLat.toFixed(4)},${numericLon.toFixed(4)}`;

    const now =
        Date.now();

    // --------------------------------------------------------
    // CACHE
    // --------------------------------------------------------

    const cached =
        BROWSER_WEATHER_CACHE.get(key);

    if (
        cached &&
        now - cached.time <
            BROWSER_WEATHER_CACHE_TTL
    ) {

        console.log(
            "Using cached Open-Meteo rainfall:",
            key
        );

        return {
            ...cached.data,
            mode: "browser-cache"
        };

    }

    // --------------------------------------------------------
    // RATE LIMIT REQUESTS
    // --------------------------------------------------------

    const elapsed =
        Date.now() -
        lastBrowserWeatherRequest;

    const wait =
        1100 - elapsed;

    if (wait > 0) {

        await new Promise(
            function (resolve) {
                setTimeout(
                    resolve,
                    wait
                );
            }
        );

    }

    lastBrowserWeatherRequest =
        Date.now();

    // --------------------------------------------------------
    // OPEN-METEO URL
    // --------------------------------------------------------

    const url =
        "https://api.open-meteo.com/v1/forecast" +
        `?latitude=${encodeURIComponent(numericLat)}` +
        `&longitude=${encodeURIComponent(numericLon)}` +
        "&current=rain,precipitation" +
        "&hourly=rain" +
        "&past_hours=168" +
        "&forecast_hours=1" +
        "&timezone=auto" +
        "&cell_selection=land";

    console.log(
        "Fetching browser-side Open-Meteo:",
        url
    );

    const response =
        await fetch(
            url,
            {
                method: "GET",
                headers: {
                    "Accept":
                        "application/json"
                }
            }
        );

    if (!response.ok) {

        throw new Error(
            `Open-Meteo returned HTTP ${response.status}.`
        );

    }

    const data =
        await response.json();

    const hourly =
        data.hourly || {};

    const rainfall =
        Array.isArray(hourly.rain)
            ? hourly.rain.map(Number)
            : [];

    if (rainfall.length < 168) {

        throw new Error(
            "Open-Meteo did not return enough hourly rainfall data."
        );

    }

    if (hourly.rain.some(value => value === null || value === undefined)) {
        throw new Error(
            "Open-Meteo returned incomplete hourly rainfall data. Please retry."
        );
    }

    const cleanRainfall = rainfall.slice();

    if (cleanRainfall.some(value => !Number.isFinite(value) || value < 0)) {
        throw new Error(
            "Open-Meteo returned invalid rainfall values. Please retry."
        );
    }

    const current = data.current || {};
    const currentRain = Number(current.rain ?? 0);
    const currentPrecipitation = Number(current.precipitation ?? 0);

    if (
        !Number.isFinite(currentRain) ||
        currentRain < 0 ||
        !Number.isFinite(currentPrecipitation) ||
        currentPrecipitation < 0
    ) {
        throw new Error(
            "Open-Meteo returned invalid current weather values. Please retry."
        );
    }

    const rainfall_24h =
        Number(
            cleanRainfall
                .slice(-24)
                .reduce(
                    (sum, value) =>
                        sum + value,
                    0
                )
                .toFixed(2)
        );

    const rainfall_3day =
        Number(
            cleanRainfall
                .slice(-72)
                .reduce(
                    (sum, value) =>
                        sum + value,
                    0
                )
                .toFixed(2)
        );

    const rainfall_7day =
        Number(
            cleanRainfall
                .slice(-168)
                .reduce(
                    (sum, value) =>
                        sum + value,
                    0
                )
                .toFixed(2)
        );

    const result = {

        rainfall_24h,

        rainfall_3day,

        rainfall_7day,

        current_rain: currentRain,

        current_precipitation: currentPrecipitation,

        source:
            "Open-Meteo",

        mode:
            "browser-live"

    };

    // --------------------------------------------------------
    // SAVE CACHE
    // --------------------------------------------------------

    BROWSER_WEATHER_CACHE.set(
        key,
        {
            time: Date.now(),
            data: result
        }
    );

    console.log(
        "Browser rainfall:",
        result
    );

    return result;

}


// ============================================================
// SHOW PREDICTION RESULT
// ============================================================

function showResult(result) {

    const risk =
        Number(result.risk);

    const safeRisk =
        Number.isFinite(risk)
            ? Math.max(
                0,
                Math.min(
                    100,
                    risk
                )
            )
            : 0;

    // --------------------------------------------------------
    // LOCATION
    // --------------------------------------------------------

    if (result.state) {

        setText(
            stateEl,
            result.state
        );

    }

    if (
        result.latitude !==
        undefined
    ) {

        setText(
            latEl,
            Number(
                result.latitude
            ).toFixed(6)
        );

    }

    if (
        result.longitude !==
        undefined
    ) {

        setText(
            lonEl,
            Number(
                result.longitude
            ).toFixed(6)
        );

    }

    // --------------------------------------------------------
    // RISK
    // --------------------------------------------------------

    setText(
        riskEl,
        safeRisk.toFixed(1)
    );

    gaugeUpdate(
        safeRisk
    );

    const level =
        String(
            result.level ||
            (
                safeRisk >= 70
                    ? "HIGH"
                    : safeRisk >= 40
                        ? "MODERATE"
                        : "LOW"
            )
        ).toUpperCase();

    setText(
        levelEl,
        level
    );

    if (levelEl) {

        if (safeRisk >= 70) {

            levelEl.className =
                "high";

        } else if (safeRisk >= 40) {

            levelEl.className =
                "moderate";

        } else {

            levelEl.className =
                "low";

        }

    }

    // --------------------------------------------------------
    // WARNING
    // --------------------------------------------------------

    if (warningEl) {

        if (safeRisk >= 70) {

            setText(
                warningEl,
                "HIGH LANDSLIDE SUSCEPTIBILITY"
            );

            warningEl.className =
                "warning warning-high";

        } else if (safeRisk >= 40) {

            setText(
                warningEl,
                "MODERATE LANDSLIDE SUSCEPTIBILITY"
            );

            warningEl.className =
                "warning warning-moderate";

        } else {

            setText(
                warningEl,
                "LOWER LANDSLIDE SUSCEPTIBILITY"
            );

            warningEl.className =
                "warning warning-low";

        }

    }

    // --------------------------------------------------------
    // ANALYSIS
    // --------------------------------------------------------

    setText(
        titleEl,
        level + " RISK"
    );

    setText(
        textEl,
        result.message ||
        result.summary ||
        `${level} model susceptibility score.`
    );

    // --------------------------------------------------------
    // REASONS
    // --------------------------------------------------------

    if (reasonsEl) {

        reasonsEl.innerHTML = "";

        if (
            Array.isArray(
                result.reasons
            )
        ) {

            result.reasons.forEach(
                function (reason) {

                    const item =
                        document.createElement(
                            "div"
                        );

                    item.className =
                        "reason";

                    item.textContent =
                        "• " + reason;

                    reasonsEl.appendChild(
                        item
                    );

                }
            );

        }

    }

    // --------------------------------------------------------
    // ENVIRONMENT
    // --------------------------------------------------------

    updateEnvironment(
        result.environment
    );

    setStatus(
        "Prediction completed."
    );

}


// ============================================================
// PREDICTION
// ============================================================
//
// IMPORTANT:
// Browser gets rainfall first.
// Then rainfall is included in /predict.
//
// This is the Render fix.
//

async function predict(
    lat,
    lon,
    state = null
) {

    if (predictionInProgress) {

        console.log(
            "Prediction already running."
        );

        return;

    }

    predictionInProgress = true;

    showPredictionLoader();

    loading();

    let predictionHttpStatus = null;

    try {

        // ----------------------------------------------------
        // VALIDATE NER
        // ----------------------------------------------------

        const detectedState =
            state ||
            getStateFromPoint(
                lat,
                lon
            );

        if (!detectedState) {

            showUnsupported(
                null
            );

            return;

        }

        if (
            !SUPPORTED_STATE_NAMES.includes(
                normalizeStateName(
                    detectedState
                )
            )
        ) {

            showUnsupported(
                detectedState
            );

            return;

        }

        // ----------------------------------------------------
        // GET RAINFALL FROM BROWSER
        // ----------------------------------------------------

        setStatus(
            "Fetching live rainfall data..."
        );

        let weather = null;

        try {

            weather = await getBrowserRainfall(
                lat,
                lon
            );

        } catch (weatherError) {

            // Do not cancel the whole prediction when the
            // browser weather provider returns incomplete data.
            // Flask has its own validated Open-Meteo fallback.
            console.warn(
                "Browser rainfall unavailable; requesting server-side weather fallback:",
                weatherError
            );

        }

        // ----------------------------------------------------
        // SEND PREDICTION TO FLASK
        // ----------------------------------------------------

        setStatus(
            weather
                ? (
                    weather.mode === "browser-cache"
                        ? "Using cached rainfall data. Running AI analysis..."
                        : "Live rainfall received. Running AI analysis..."
                )
                : "Browser weather unavailable. Trying server weather fallback..."
        );

        const controller =
            new AbortController();

        const timeout =
            setTimeout(
                function () {
                    controller.abort();
                },
                30000
            );

        let response;

        try {

            response =
                await fetch(
                    "/predict",
                    {
                        method: "POST",

                        headers: {
                            "Content-Type":
                                "application/json"
                        },

                        body:
                            JSON.stringify({

                                latitude:
                                    Number(lat),

                                longitude:
                                    Number(lon),

                                state:
                                    detectedState,

                                // When browser weather is unavailable,
                                // omit this field so Flask can use its
                                // existing server-side weather fallback.
                                weather: weather
                                    ? {
                                        rainfall_24h: weather.rainfall_24h,
                                        rainfall_3day: weather.rainfall_3day,
                                        rainfall_7day: weather.rainfall_7day,
                                        current_rain: weather.current_rain,
                                        current_precipitation: weather.current_precipitation,
                                        source: weather.source,
                                        mode: weather.mode
                                    }
                                    : undefined

                            }),

                        signal:
                            controller.signal
                    }
                );

        } finally {

            clearTimeout(
                timeout
            );

        }

        predictionHttpStatus = response.status;

        // ----------------------------------------------------
        // READ JSON SAFELY
        // ----------------------------------------------------

        let result = {};

        try {

            result =
                await response.json();

        } catch (jsonError) {

            throw new Error(
                `Server returned HTTP ${response.status}.`
            );

        }

        console.log(
            "Prediction response:",
            result
        );

        // ----------------------------------------------------
        // UNSUPPORTED REGION
        // ----------------------------------------------------

        if (
            response.status === 403 ||
            result.supported === false
        ) {

            showUnsupported(
                result.state ||
                detectedState
            );

            return;

        }

        // ----------------------------------------------------
        // SERVER ERROR
        // ----------------------------------------------------

        if (!response.ok) {

            throw new Error(
                result.error ||
                result.details ||
                `Prediction failed with HTTP ${response.status}.`
            );

        }

        // ----------------------------------------------------
        // SUCCESS
        // ----------------------------------------------------

        showResult(
            result
        );

    } catch (error) {

        console.error(
            "Prediction error:",
            error
        );

        setText(
            riskEl,
            "--"
        );

        if (gauge) {

            gauge.style.background =
                "rgba(255,255,255,.07)";

        }

        setText(
            levelEl,
            "ERROR"
        );

        if (levelEl) {
            levelEl.className =
                "neutral";
        }

        setText(
            warningEl,
            "PREDICTION UNAVAILABLE"
        );

        if (warningEl) {
            warningEl.className =
                "warning warning-high";
        }

        setText(
            titleEl,
            "Analysis temporarily unavailable"
        );

        const temporaryServerIssue =
            (predictionHttpStatus !== null && predictionHttpStatus >= 500) ||
            error.name === "AbortError" ||
            error instanceof TypeError;

        setText(
            textEl,
            temporaryServerIssue
                ? "The prediction service is temporarily unavailable. The free Render service may be restarting or reaching its resource limits. Please wait a little and try again. If the problem continues, refresh the page and try later."
                : (
                    error.message ||
                    "The prediction could not be completed. Please try again later."
                )
        );

        if (reasonsEl) {
            reasonsEl.innerHTML = "";

            if (temporaryServerIssue) {
                const retryButton = document.createElement("button");
                retryButton.type = "button";
                retryButton.textContent = "Try prediction again";
                retryButton.setAttribute("aria-label", "Retry prediction for this location");
                retryButton.style.cssText = "margin-top:12px;padding:10px 16px;border:1px solid rgba(96,210,230,.55);border-radius:9px;background:rgba(32,223,242,.12);color:inherit;font:inherit;font-weight:600;cursor:pointer;";
                retryButton.addEventListener("click", function () {
                    if (!predictionInProgress) {
                        predict(lat, lon, state || getStateFromPoint(lat, lon));
                    }
                });
                reasonsEl.appendChild(retryButton);
            }
        }

        resetEnvironment();

        setStatus(
            temporaryServerIssue
                ? "Prediction service temporarily unavailable. Please retry in a moment."
                : "Prediction failed. Please try again."
        );

    } finally {

        predictionInProgress = false;

        hidePredictionLoader();

    }

}


// ============================================================
// SELECT LOCATION
// ============================================================

async function selectLocation(
    lat,
    lon,
    state = null
) {

    const detectedState =
        state ||
        getStateFromPoint(
            lat,
            lon
        );

    if (!detectedState) {

        showUnsupported(
            null
        );

        return;

    }

    if (
        !SUPPORTED_STATE_NAMES.includes(
            normalizeStateName(
                detectedState
            )
        )
    ) {

        showUnsupported(
            detectedState
        );

        return;

    }

    // --------------------------------------------------------
    // MAP MARKER
    // --------------------------------------------------------

    if (marker) {

        map.removeLayer(
            marker
        );

    }

    marker =
        L.marker(
            [
                lat,
                lon
            ]
        ).addTo(
            map
        );

    marker.bindPopup(
        `
        <b>${detectedState}</b><br>
        Latitude: ${Number(lat).toFixed(4)}<br>
        Longitude: ${Number(lon).toFixed(4)}
        `
    ).openPopup();

    // --------------------------------------------------------
    // LOCATION UI
    // --------------------------------------------------------

    setText(
        nameEl,
        detectedState
    );

    setText(
        stateEl,
        detectedState
    );

    setText(
        latEl,
        Number(lat).toFixed(6)
    );

    setText(
        lonEl,
        Number(lon).toFixed(6)
    );

    // Resolve locality details while the model assesses this coordinate.
    await Promise.all([
        predict(lat, lon, detectedState),
        loadSelectedLocationDetails(lat, lon, detectedState)
    ]);

}


// ============================================================
// LIVE MODEL-ASSESSED LOCATIONS
// ============================================================

async function refreshLiveRiskLocations() {
    if (liveRiskRequestInProgress) return;
    liveRiskRequestInProgress = true;
    try {
        const response = await fetch("/live-risk-locations", {
            method: "GET",
            headers: { "Accept": "application/json" },
            cache: "no-store"
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || `Live overview returned HTTP ${response.status}.`);
        if (!Array.isArray(result.locations)) throw new Error("Live overview response was incomplete.");

        liveRiskLayer.clearLayers();
        result.locations.forEach(location => {
            const level = String(location.css_level || location.level || "").trim().toLowerCase();
            const styles = {
                low: { color: "#39d9a8", size: 30, label: "LOW" },
                moderate: { color: "#ffc44d", size: 34, label: "MODERATE" },
                high: { color: "#ff454f", size: 38, label: "HIGH" }
            };
            const style = styles[level] || styles.low;
            const lat = Number(location.latitude);
            const lon = Number(location.longitude);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

            // Classic location-pin silhouette with a glossy 3D face and risk-coloured halo.
            const icon = L.divIcon({
                className: `live-risk-pin-wrap live-risk-pin-${level}`,
                html: `<span class="live-risk-pin" style="--pin-color:${style.color}"><svg viewBox="0 0 40 52" role="img" aria-hidden="true"><path class="live-risk-pin-shadow" fill="#061522" stroke="#ffffff" stroke-width="2.8" d="M20 2 C9.5 2 2 10 2 20.2 C2 33 20 50 20 50 S38 33 38 20.2 C38 10 30.5 2 20 2Z"/><path class="live-risk-pin-face" fill="${style.color}" stroke="${style.color}" stroke-width="1.2" d="M20 2 C9.5 2 2 10 2 20.2 C2 33 20 50 20 50 S38 33 38 20.2 C38 10 30.5 2 20 2Z"/><ellipse cx="20" cy="19.5" rx="9.5" ry="9.5" class="live-risk-pin-center" fill="#071827" stroke="#ffffff" stroke-width="2.2"/><path d="M13.5 13.5 Q17 9.5 22 10" class="live-risk-pin-shine"/></svg></span>`,
                iconSize: [30, 39],
                iconAnchor: [15, 37],
                popupAnchor: [0, -34]
            });
            const point = L.marker([lat, lon], {
                icon,
                keyboard: true,
                title: `${location.name}, ${location.state} — ${location.level} ${Number(location.risk).toFixed(1)}%`,
                alt: `${location.level} model assessment at ${location.name}`
            });
            const popup = document.createElement("div");
            popup.className = "live-risk-popup";
            const heading = document.createElement("strong");
            heading.textContent = location.name || `Near ${location.state}`;
            const stateLine = document.createElement("div");
            stateLine.textContent = location.state;
            const localityLine = document.createElement("div");
            const localityParts = [
                location.settlement,
                location.area,
                location.district
            ].filter((value, index, values) => value && values.indexOf(value) === index);
            localityLine.textContent = localityParts.length
                ? `Locality: ${localityParts.join(", ")}`
                : "Locality: Not available in map data";
            localityLine.style.marginTop = "5px";
            const postcodeLine = document.createElement("div");
            postcodeLine.textContent = location.postcode
                ? `PIN code: ${location.postcode}`
                : "PIN code: Not available in map data";
            postcodeLine.style.marginTop = "3px";
            const details = document.createElement("div");
            details.textContent = `${location.level} · ${Number(location.risk).toFixed(1)}% model susceptibility score`;
            details.style.fontWeight = "700";
            details.style.marginTop = "5px";
            const rainfall = document.createElement("div");
            rainfall.textContent = `Rainfall: 24h ${Number(location.rainfall_24h).toFixed(1)} mm · 3d ${Number(location.rainfall_3day).toFixed(1)} mm · 7d ${Number(location.rainfall_7day).toFixed(1)} mm`;
            rainfall.style.marginTop = "5px";
            const coordinates = document.createElement("small");
            coordinates.textContent = `Coordinates: ${lat.toFixed(4)}, ${lon.toFixed(4)}`;
            coordinates.style.display = "block";
            coordinates.style.marginTop = "5px";
            const updated = document.createElement("small");
            updated.textContent = `Model data updated: ${result.updated_at || "time unavailable"}${result.stale ? " · LAST KNOWN DATA" : ""}`;
            updated.style.display = "block";
            updated.style.marginTop = "5px";
            popup.append(heading, stateLine, localityLine, postcodeLine, details, rainfall, coordinates, updated);
            point.bindPopup(popup, { maxWidth: 280 });
            point.addTo(liveRiskLayer);
        });

        console.log("Live model sites refreshed:", result.site_count || result.locations.length, result.updated_at || "", result.stale ? "(stale)" : "");
    } catch (error) {
        console.warn("Live risk locations could not be refreshed:", error);
    } finally {
        liveRiskRequestInProgress = false;
    }
}

// ============================================================
// MAP CLICK
// ============================================================

map.on(
    "click",
    function (event) {

        const lat =
            event.latlng.lat;

        const lon =
            event.latlng.lng;

        const state =
            getStateFromPoint(
                lat,
                lon
            );

        if (!state) {

            showUnsupported(
                null
            );

            return;

        }

        selectLocation(
            lat,
            lon,
            state
        );

    }
);


// ============================================================
// SEARCH LOCATION
// ============================================================

async function searchLocation() {

    const query =
        input
            ? input.value.trim()
            : "";

    if (!query) {

        setStatus(
            "Please enter a location."
        );

        return;

    }

    if (searchBtn) {

        searchBtn.disabled =
            true;

        searchBtn.textContent =
            "Searching...";

    }

    setStatus(
        `Searching for "${query}"...`
    );

    try {

        const response =
            await fetch(
                "/search-location",
                {
                    method: "POST",

                    headers: {
                        "Content-Type":
                            "application/json"
                    },

                    body:
                        JSON.stringify({
                            location:
                                query
                        })
                }
            );

        let result = {};

        try {

            result =
                await response.json();

        } catch (error) {

            throw new Error(
                `Location service returned HTTP ${response.status}.`
            );

        }

        if (!response.ok) {

            throw new Error(
                result.error ||
                "Location not found."
            );

        }

        const lat =
            Number(
                result.latitude
            );

        const lon =
            Number(
                result.longitude
            );

        if (
            !Number.isFinite(lat) ||
            !Number.isFinite(lon)
        ) {

            throw new Error(
                "Invalid coordinates returned by search."
            );

        }

        // ----------------------------------------------------
        // CHECK SUPPORTED REGION BEFORE PREDICTION
        // ----------------------------------------------------

        if (
            result.supported === false
        ) {

            map.setView(
                [lat, lon],
                10
            );

            setText(
                nameEl,
                result.display_name ||
                query
            );

            setText(
                stateEl,
                result.state ||
                "--"
            );

            setText(
                latEl,
                lat.toFixed(6)
            );

            setText(
                lonEl,
                lon.toFixed(6)
            );

            showUnsupported(
                result.state
            );

            return;

        }

        // ----------------------------------------------------
        // MOVE MAP
        // ----------------------------------------------------

        map.setView(
            [lat, lon],
            10
        );

        // ----------------------------------------------------
        // MARKER
        // ----------------------------------------------------

        if (marker) {

            map.removeLayer(
                marker
            );

        }

        marker =
            L.marker(
                [lat, lon]
            ).addTo(
                map
            );

        marker.bindPopup(
            `<b>${
                result.state ||
                result.display_name ||
                query
            }</b>`
        ).openPopup();

        // ----------------------------------------------------
        // LOCATION UI
        // ----------------------------------------------------

        setText(
            nameEl,
            result.display_name ||
            query
        );

        setText(
            stateEl,
            result.state ||
            "--"
        );

        setText(
            latEl,
            lat.toFixed(6)
        );

        setText(
            lonEl,
            lon.toFixed(6)
        );

        // ----------------------------------------------------
        // PREDICTION
        // ----------------------------------------------------

        await Promise.all([
            predict(lat, lon, result.state || null),
            loadSelectedLocationDetails(lat, lon, result.state || null)
        ]);

        setStatus(
            "📍 " +
            (
                result.display_name ||
                query
            )
        );

    } catch (error) {

        console.error(
            "Search error:",
            error
        );

        setStatus(
            "❌ " +
            (
                error.message ||
                "Location search failed."
            )
        );

    } finally {

        if (searchBtn) {

            searchBtn.disabled =
                false;

            searchBtn.textContent =
                "Search";

        }

    }

}


// ============================================================
// SEARCH BUTTON
// ============================================================

if (searchBtn) {

    searchBtn.addEventListener(
        "click",
        searchLocation
    );

}


// ============================================================
// ENTER KEY
// ============================================================

if (input) {

    input.addEventListener(
        "keydown",
        function (event) {

            if (
                event.key === "Enter"
            ) {

                event.preventDefault();

                searchLocation();

            }

        }
    );

}


// ============================================================
// ABOUT MODAL
// ============================================================

const aboutButton =
    $("about");

const closeButton =
    $("close");

const modal =
    $("modal");

if (
    aboutButton &&
    modal
) {

    aboutButton.addEventListener(
        "click",
        function () {

            modal.classList.remove(
                "hidden"
            );

        }
    );

}

if (
    closeButton &&
    modal
) {

    closeButton.addEventListener(
        "click",
        function () {

            modal.classList.add(
                "hidden"
            );

        }
    );

}

if (modal) {

    modal.addEventListener(
        "click",
        function (event) {

            if (
                event.target === modal
            ) {

                modal.classList.add(
                    "hidden"
                );

            }

        }
    );

}



// ============================================================
// MAP LAYERS: TERRAIN + HISTORICAL MODEL SAMPLE SCORES
// ============================================================

function riskSampleColor(level) {
    if (level === "high") return "#ef5350";
    if (level === "moderate") return "#f6b94a";
    return "#31c99a";
}

async function loadSusceptibilitySamples() {
    if (susceptibilityOverlayLoaded) return;
    susceptibilityOverlayLoaded = true;

    try {
        const response = await fetch("/susceptibility-samples", {
            method: "GET",
            cache: "default",
            headers: { "Accept": "application/geo+json, application/json" }
        });
        if (!response.ok) throw new Error("Historical model sample request failed.");
        const geo = await response.json();
        if (!geo || geo.type !== "FeatureCollection" || !Array.isArray(geo.features)) {
            throw new Error("Invalid historical model sample data.");
        }

        susceptibilitySampleLayer.clearLayers();
        geo.features.forEach(feature => {
            const coords = feature.geometry && feature.geometry.coordinates;
            const props = feature.properties || {};
            if (!Array.isArray(coords) || coords.length < 2) return;

            const sampleLevel = String(props.css_level || "").toLowerCase();
            const sampleIsHigh = sampleLevel === "high";
            const sampleIsModerate = sampleLevel === "moderate";
            const sampleColor = sampleIsHigh ? "#e53935" : sampleIsModerate ? "#ff9800" : riskSampleColor(sampleLevel);
            const point = L.circleMarker([coords[1], coords[0]], {
                radius: sampleIsHigh ? 8 : 7,
                color: sampleColor,
                weight: sampleIsHigh || sampleIsModerate ? 2 : 1,
                opacity: 1,
                fillColor: sampleColor,
                fillOpacity: 1,
                renderer: liveRiskSvgRenderer,
                interactive: true
            });

            point.bindPopup(
                '<strong>' + String(props.level || "Model score") + ' · ' +
                Number(props.risk || 0).toFixed(1) + '%</strong><br>' +
                String(props.state || "Northeast India") + '<br>' +
                'Recorded rainfall: ' + Number(props.rainfall_24h || 0).toFixed(1) +
                ' mm / 24h<br><small>Historical model sample; not a live warning.</small>'
            );
            susceptibilitySampleLayer.addLayer(point);
        });

        if (mapLayerControl) {
            mapLayerControl.remove();
        }
        mapLayerControl = L.control.layers(
            {
                "Terrain relief": baseMapLayer,
                "Street map": streetMapLayer,
                "Topographic map": topographicMapLayer
            },
            {
                "Historical model samples": susceptibilitySampleLayer,
                "Current model scores (reference sites)": liveRiskLayer
            },
            { collapsed: true, position: "topright" }
        ).addTo(map);

        console.info("Historical model sample overlay loaded:", geo.sample_count || geo.features.length);
    } catch (error) {
        susceptibilityOverlayLoaded = false;
        console.warn("Historical model sample overlay unavailable:", error);
        if (!mapLayerControl) {
            mapLayerControl = L.control.layers(
                { "Terrain relief": baseMapLayer, "Street map": streetMapLayer, "Topographic map": topographicMapLayer },
                { "Live high/moderate locations": liveRiskLayer },
                { collapsed: true, position: "topright" }
            ).addTo(map);
        }
    }
}

// ============================================================
// INITIALIZE MAP + BOUNDARY
// ============================================================

window.addEventListener(
    "load",
    function () {

        setTimeout(
            function () {

                map.invalidateSize(
                    true
                );

                loadRegion();
                refreshLiveRiskLocations();
                loadSusceptibilitySamples();

                if (liveRiskRefreshTimer) {
                    clearInterval(liveRiskRefreshTimer);
                }
                liveRiskRefreshTimer = setInterval(
                    refreshLiveRiskLocations,
                    5 * 60 * 1000
                );

            },
            300
        );

    }
);


// ============================================================
// BACKEND HEALTH CHECK
// ============================================================

window.addEventListener(
    "load",
    async function () {

        try {

            const response =
                await fetch(
                    "/health"
                );

            if (!response.ok) {
                return;
            }

            const health =
                await response.json();

            console.log(
                "Backend health:",
                health
            );

            if (
                health.model_loaded === false
            ) {

                setStatus(
                    "⚠ Model not loaded. Check the models folder."
                );

            }

        } catch (error) {

            console.warn(
                "Backend health check unavailable."
            );

        }

    }
);


// ============================================================
// ============================================================
// FINAL
// ============================================================

console.log(
    "LandslideGuard frontend loaded successfully."
);

console.log(
    "NER states:",
    NORTHEAST_STATES
);

console.log(
    "Browser-side Open-Meteo rainfall:",
    "ENABLED"
);
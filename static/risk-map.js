(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const mapElement = $("risk-map");
  if (!mapElement || typeof L === "undefined") {
    console.error("Risk map could not initialize: map element or Leaflet is missing.");
    return;
  }

  const map = L.map("risk-map", { preferCanvas: true }).setView([25.7, 93.2], 6);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18,
    attribution: "&copy; OpenStreetMap contributors"
  }).addTo(map);

  let boundaryLayer = null;
  let marker = null;
  let busy = false;

  const setStatus = message => { $("search-status").textContent = message || ""; };
  const setText = (id, value) => { const el = $(id); if (el) el.textContent = value ?? "--"; };
  const number = (value, digits=1) => Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : "--";

  async function loadBoundary() {
    try {
      const response = await fetch("/ner-states");
      if (!response.ok) throw new Error("Boundary request failed (" + response.status + ")");
      const geojson = await response.json();
      boundaryLayer = L.geoJSON(geojson, {
        style: { color:"#37d8b4", weight:2.5, opacity:.95, fillColor:"#2ebd9d", fillOpacity:.10 }
      }).addTo(map);
      if (boundaryLayer.getBounds().isValid()) map.fitBounds(boundaryLayer.getBounds(), { padding:[18,18] });
      setStatus("Northeast India boundary loaded. Select a point inside the highlighted region.");
    } catch (error) {
      console.error(error);
      setStatus("Could not load the Northeast India boundary. Please refresh the page.");
    }
  }

  async function getRainfall(lat, lon) {
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.search = new URLSearchParams({
      latitude: lat, longitude: lon, daily: "precipitation_sum",
      past_days: 7, forecast_days: 1, timezone: "auto"
    }).toString();
    const response = await fetch(url.toString());
    if (!response.ok) throw new Error("Rainfall service returned HTTP " + response.status);
    const data = await response.json();
    const values = (data.daily?.precipitation_sum || []).slice(0, 7).map(v => Number(v) || 0);
    if (values.length < 7) throw new Error("Rainfall history is incomplete.");
    return {
      rainfall_24h: values[values.length - 1],
      rainfall_3day: values.slice(-3).reduce((a,b)=>a+b,0),
      rainfall_7day: values.reduce((a,b)=>a+b,0),
      current_rain: 0,
      current_precipitation: 0,
      source: "Open-Meteo",
      mode: "browser-live"
    };
  }

  function showUnsupported(data) {
    setText("analysis-title", data.title || "Outside supported region");
    setText("analysis-text", data.message || data.error || "Prediction is available only for Northeast India.");
    setText("warning", data.error || "Select a location inside Northeast India.");
    $("warning").className = "warning warning-neutral";
  }

  async function assess(lat, lon, label="Selected location") {
    if (busy) return;
    busy = true;
    setStatus("Checking location and retrieving rainfall data…");
    if (marker) marker.remove();
    marker = L.marker([lat, lon]).addTo(map).bindPopup(label).openPopup();
    setText("location-name", label);
    setText("latitude", number(lat, 5));
    setText("longitude", number(lon, 5));
    try {
      const weather = await getRainfall(lat, lon);
      setText("rainfall-24h", number(weather.rainfall_24h));
      setText("rainfall-3day", number(weather.rainfall_3day));
      setText("rainfall-7day", number(weather.rainfall_7day));
      setStatus("Rainfall retrieved. Running the susceptibility model…");
      const response = await fetch("/predict", {
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({latitude:lat, longitude:lon, weather})
      });
      const result = await response.json();
      if (!response.ok || result.supported === false) {
        showUnsupported(result);
        if (result.state) setText("state-name", result.state);
        return;
      }
      setText("state-name", result.state || "Northeast India");
      setText("risk-value", number(result.risk, 1) + "%");
      setText("risk-level", result.level || "ASSESSED");
      $("risk-level").className = result.css_level || "risk-neutral";
      $("gauge").style.setProperty("--risk", (Math.max(0,Math.min(100,Number(result.risk)||0))*3.6)+"deg");
      const warningClass = result.warning_css === "high" ? "warning-high" : result.warning_css === "low" ? "warning-low" : "warning-neutral";
      $("warning").className = "warning " + warningClass;
      setText("warning", result.warning || result.summary || "Assessment complete.");
      setText("analysis-title", result.summary || "Assessment complete");
      setText("analysis-text", result.early_warning?.message || result.summary || "Susceptibility assessment generated for the selected location.");
      const env = result.environment || {};
      setText("env-elevation", number(env.elevation)); setText("env-slope", number(env.slope));
      setText("env-aspect", number(env.aspect)); setText("env-rainfall", number(env.annual_rainfall));
      setText("env-clay", number(env.soil_clay)); setText("env-sand", number(env.soil_sand)); setText("env-ph", number(env.soil_ph,2));
      const reasons = $("reasons"); reasons.replaceChildren();
      (result.reasons || []).forEach(reason => { const li=document.createElement("li"); li.textContent=typeof reason==="string"?reason:(reason.text || JSON.stringify(reason)); reasons.appendChild(li); });
      setStatus("Assessment complete. Results are shown in the panel.");
      marker.bindPopup((result.state || label) + " · " + number(result.risk,1) + "% susceptibility").openPopup();
    } catch (error) {
      console.error(error);
      setStatus("Unable to complete assessment: " + error.message);
      setText("analysis-title", "Assessment unavailable");
      setText("analysis-text", "Please try again shortly. Check your connection and the live data service.");
    } finally {
      busy = false;
    }
  }

  map.on("click", event => assess(event.latlng.lat, event.latlng.lng));
  $("search-button").addEventListener("click", async () => {
    const query = $("location-search").value.trim();
    if (!query) { setStatus("Enter a place name first."); return; }
    setStatus("Searching for " + query + "…");
    try {
      const response = await fetch("/search-location", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({location:query})
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Location not found.");
      map.setView([result.latitude,result.longitude], 9);
      await assess(result.latitude,result.longitude,result.display_name || query);
    } catch(error) { setStatus(error.message); }
  });
  $("location-search").addEventListener("keydown", event => {
    if (event.key === "Enter") $("search-button").click();
  });

  loadBoundary();
  window.addEventListener("resize", () => map.invalidateSize());
  setTimeout(() => map.invalidateSize(), 250);
})();
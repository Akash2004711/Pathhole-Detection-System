// Map helper. Uses Leaflet (OpenStreetMap tiles) which works without any API
// key, as permitted by the spec. If GOOGLE_MAPS_API_KEY is configured the app
// still works; Leaflet is the default, honest, always-available map layer.

let leafletLoading;
function loadLeaflet() {
    if (window.L) return Promise.resolve(window.L);
    if (leafletLoading) return leafletLoading;
    leafletLoading = new Promise((resolve, reject) => {
        const css = document.createElement("link");
        css.rel = "stylesheet";
        css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
        document.head.appendChild(css);
        const js = document.createElement("script");
        js.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
        js.onload = () => resolve(window.L);
        js.onerror = () => {
            leafletLoading = null;
            reject(new Error("Could not load the map. Check your connection."));
        };
        document.head.appendChild(js);
    });
    return leafletLoading;
}

const STATUS_MARKER_COLORS = {
    submitted: "#2563eb", under_review: "#6366f1", verified: "#0891b2",
    assigned: "#f59e0b", in_progress: "#f97316", resolved: "#16a34a",
    rejected: "#6b7280", duplicate: "#6b7280", reopened: "#dc2626",
};

async function createMap(elementId, center = [12.97, 77.59], zoom = 12) {
    const L = await loadLeaflet();
    const map = L.map(elementId).setView(center, zoom);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap contributors",
        maxZoom: 19,
    }).addTo(map);
    return { L, map };
}

// Keep the original numeric precision for display, map pins and navigation.
function coordinatesFor(location) {
    const { latitude, longitude } = location || {};
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
        !Number.isFinite(longitude) || Math.abs(longitude) > 180) return null;
    return [latitude, longitude];
}

function reportLocationHtml(report) {
    const pos = coordinatesFor(report.location);
    const address = report.address ? escapeHtml(report.address) + "<br>" : "";
    if (!pos) return address + "Coordinates unavailable";
    const query = encodeURIComponent(pos.join(","));
    return address + `<span class="mono">${pos.join(", ")}</span><br>` +
        `<a href="https://www.google.com/maps/search/?api=1&amp;query=${query}" target="_blank" rel="noopener noreferrer">Open in Google Maps</a>`;
}

function addReportMarkers(L, map, reports, fit = true) {
    const layer = L.layerGroup().addTo(map);
    const bounds = [];
    reports.forEach(r => {
        const pos = coordinatesFor(r.location);
        if (!pos) return;
        bounds.push(pos);
        const color = STATUS_MARKER_COLORS[r.status] || "#2563eb";
        const marker = L.circleMarker(pos, {
            radius: 8, color, fillColor: color, fillOpacity: 0.8, weight: 2,
        });
        marker.bindPopup(
            `<strong>Report ${escapeHtml(r.id.slice(0, 8))}</strong><br>` +
            `Status: ${escapeHtml(STATUS_LABELS[r.status] || r.status)}<br>` +
            `Potholes: ${escapeHtml(r.pothole_count)}<br>` +
            (r.priority ? `Priority: ${escapeHtml(r.priority)}<br>` : "") +
            reportLocationHtml(r)
        );
        marker.on("click", () => { if (window.__onMarkerClick) window.__onMarkerClick(r); });
        layer.addLayer(marker);
    });
    if (fit && bounds.length) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 18 });
    return layer;
}

// Request the browser's current position (explicit permission).
function getCurrentPosition() {
    return new Promise((resolve, reject) => {
        if (!navigator.geolocation) {
            reject(new Error("Geolocation is not supported by this browser."));
            return;
        }
        navigator.geolocation.getCurrentPosition(
            pos => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
            err => reject(err),
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
        );
    });
}

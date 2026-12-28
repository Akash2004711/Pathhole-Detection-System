// Loaded exclusively by the Firebase Hosting build. All database operations
// use the current Firebase user's credentials and the deployed Firestore rules.
window.hostedApp = (() => {
    const guest = location.pathname.endsWith("/user.html") && location.search === "?detect";
    const db = () => firebase.firestore();
    const reports = () => db().collection("reports");
    const now = () => new Date().toISOString();
    const text = value => typeof value === "string" ? value : "";
    const number = value => Number.isFinite(value) ? value : 0;

    // The browser cannot list citizen reports under the existing rules.
    // Remember only document IDs here. Every read still goes through Firestore.
    function myIds(uid) {
        try {
            const ids = JSON.parse(localStorage.getItem("report-ids:" + uid) || "[]");
            return ids.filter(id => /^[a-zA-Z0-9]{20}$/.test(id)).slice(0, 200);
        } catch { return []; }
    }

    function readReport(doc) {
        // Firestore accepts client submissions, so only use expected fields.
        const r = doc.data();
        const status = Object.hasOwn(STATUS_LABELS, r.status) ? r.status : "unknown";
        return {
            id: doc.id, status, priority: text(r.priority),
            created_at: text(r.created_at), verified_at: text(r.verified_at),
            assigned_at: text(r.assigned_at), completed_at: text(r.completed_at),
            address: text(r.address), description: text(r.description),
            location: coordinatesFor(r.location) ? r.location : null,
            assigned_team_name: text(r.assigned_team_name),
            pothole_count: number(r.pothole_count), max_confidence: number(r.max_confidence)
        };
    }

    async function profile(user) {
        const claims = (await user.getIdTokenResult()).claims;
        const snap = await db().collection("users").doc(user.uid).get();
        const data = snap.data() || {};
        const role = data.role || claims.role || null;
        if (role === "government_authority" && claims.role !== role) {
            throw new Error("This authority account needs an administrator to refresh its Firebase role.");
        }
        return { uid: user.uid, email: user.email, role,
            display_name: data.display_name || user.displayName || "" };
    }

    async function submit(user, body) {
        const id = reports().doc();
        const stamp = now();
        await id.set({
            ...body, reporter_uid: user.uid, reporter_email: user.email,
            status: "submitted", priority: null, assigned_team_id: null,
            created_at: stamp, updated_at: stamp
        });
        try {
            const ids = [id.id, ...myIds(user.uid)].slice(0, 200);
            localStorage.setItem("report-ids:" + user.uid, JSON.stringify(ids));
        } catch { alert("Report saved. Keep this report ID because browser storage is unavailable: " + id.id); }
        return { id: id.id };
    }

    function analytics(rows) {
        const group = key => {
            const counts = Object.create(null);
            for (const row of rows) {
                const label = key(row);
                counts[label] = (counts[label] || 0) + 1;
            }
            return counts;
        };
        const hours = (from, to) => {
            const times = rows.map(r => Date.parse(r[to]) - Date.parse(r[from])).filter(Number.isFinite);
            return times.length ? Math.round(times.reduce((a,b) => a + b, 0) / times.length / 36000) / 100 : null;
        };
        const s = group(r => r.status), p = group(r => r.priority || "unset");
        const areas = group(r => r.address.split(",")[0].trim() || "Unknown");
        return {
            total_reports: rows.length, by_status: s, by_priority: p,
            by_area: Object.fromEntries(Object.entries(areas).sort((a,b) => b[1] - a[1]).slice(0, 15)),
            new_reports: s.submitted || 0,
            pending_verification: (s.submitted || 0) + (s.under_review || 0),
            high_priority: (p.high || 0) + (p.critical || 0),
            awaiting_assignment: s.verified || 0,
            active_repairs: (s.assigned || 0) + (s.in_progress || 0),
            completed_repairs: s.resolved || 0, rejected: s.rejected || 0,
            avg_hours_submit_to_verify: hours("created_at", "verified_at"),
            avg_hours_assign_to_complete: hours("assigned_at", "completed_at")
        };
    }

    async function request(path, {method = "GET", json, body}) {
        const url = new URL(path, location.origin);
        const route = url.pathname, params = url.searchParams;
        if (route === "/api/detection/image" || route === "/api/detection/video") {
            const { detect } = await import("./detect.mjs");
            return detect(body.get("file"), route.endsWith("video"), params.get("store") === "false");
        }
        const user = PDS.auth()?.currentUser;
        if (!user) throw new Error("Sign in to continue.");
        if (route === "/api/auth/me" && method === "GET") return profile(user);
        if (route === "/api/auth/me" && method === "PATCH") {
            await db().collection("users").doc(user.uid).update({ display_name: json.display_name, updated_at: now() });
            return json;
        }
        if (route === "/api/auth/register-profile") {
            if (json.role !== "user") throw new Error("Authority accounts require an administrator.");
            const record = { uid: user.uid, email: user.email, display_name: json.display_name,
                role: "user", account_status: "active", created_at: now(), updated_at: now() };
            await db().collection("users").doc(user.uid).set(record);
            return record;
        }
        if (route === "/api/reports" && method === "POST") return submit(user, json);
        if (route === "/api/reports/my" || route === "/api/reports/nearby") {
            const snapshots = await Promise.all(myIds(user.uid).map(id => reports().doc(id).get()));
            let rows = snapshots.filter(d => d.exists).map(readReport);
            if (params.has("radius_km")) {
                const center = L.latLng(Number(params.get("lat")), Number(params.get("lng")));
                rows = rows.filter(r => r.location && center.distanceTo(coordinatesFor(r.location)) <= 5000);
            }
            return { reports: rows };
        }
        const match = route.match(/^\/api\/reports\/([^/]+)(\/history)?$/);
        if (match && match[2]) {
            // Only authorities can read the audit collection.
            if ((await user.getIdTokenResult()).claims.role !== "government_authority") return { history: [] };
            const history = await db().collection("reportHistory").where("report_id", "==", match[1]).get();
            return { history: history.docs.map(doc => doc.data()).sort((a,b) => a.created_at.localeCompare(b.created_at)) };
        }
        if (match) {
            const doc = await reports().doc(match[1]).get();
            if (!doc.exists) throw new Error("Report unavailable.");
            return readReport(doc);
        }
        if (route === "/api/authority/reports" || route === "/api/authority/analytics") {
            const result = await reports().orderBy("created_at", "desc").limit(500).get();
            const rows = result.docs.map(readReport);
            if (route.endsWith("analytics")) return analytics(rows);
            return { reports: rows.filter(r => ["status", "priority"].every(k => !params.get(k) || r[k] === params.get(k))) };
        }
        if (route.startsWith("/api/authority/maintenance-teams")) {
            const teams = db().collection("maintenanceTeams");
            if (method === "POST") return teams.add({ ...json, created_at: now(), active: true });
            if (method === "PATCH") return teams.doc(route.split("/").pop()).update({ active: json.active });
            return { teams: (await teams.get()).docs.map(d => ({ ...d.data(), id: d.id })) };
        }
        throw new Error("This action requires the FastAPI server.");
    }

    function setup() {
        const intro = document.querySelector(".intro");
        if (intro) {
            intro.querySelector("p").textContent = "Check a road photo, video or live camera feed on your device. Sign in to save a report to this project’s dashboard.";
            const link = document.createElement("a");
            link.href = "user.html?detect";
            link.className = "camera-button";
            link.style.marginTop = "16px";
            link.textContent = "Try detection without signing in";
            intro.append(link);
            const authority = document.querySelector('input[value="government_authority"]');
            authority.disabled = true;
            authority.closest("label").style.display = "none";
            authority.closest(".radio-row").append("Authority access is assigned by an administrator.");
            document.querySelector('input[value="user"]').checked = true;
            document.querySelector("footer p").textContent = "Pothole Detection System · YOLO + Firebase";
        }
        const dashboard = document.querySelector(".dash-main");
        if (!dashboard) return;
        const note = document.createElement("p");
        note.className = "small-text";
        dashboard.prepend(note);
        if (document.body.classList.contains("authority")) {
            note.textContent = "Showing up to 500 recent reports. Use the FastAPI dashboard for repair assignments and status changes.";
            return;
        }
        document.querySelector("#view-detect .small-text").textContent =
            "Detection runs on this device. Photos and video stay in your browser. Video is sampled once per second.";
        document.getElementById("autoReportToggle").checked = false;
        note.textContent = "Submitted reports go to the project database. My Reports and Nearby show submissions from this browser. Photos and videos stay on your device. Email alerts are off.";
        if (guest) {
            note.textContent = "Try the detector without an account. Sign in to submit reports.";
            document.querySelector(".brand span").textContent = "Pothole Detection";
            document.querySelector(".nav-links").innerHTML = '<a class="nav-btn" href="index.html">Sign in</a>';
            document.getElementById("autoReportToggle").closest("label").removeAttribute("style");
            document.getElementById("autoReportToggle").closest("label").hidden = true;
        }
    }

    setup();
    return { guest, request };
})();

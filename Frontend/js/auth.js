// Firebase authenticates the browser. The API resolves the same role it
// enforces for dashboard requests, even for accounts with only a role claim.
function dashboardFor(role) {
    if (role === "government_authority") return "authority.html";
    if (role === "user") return "user.html";
    if (role == null) return "index.html";
    throw new Error("Unrecognized account type. Contact your administrator.");
}

async function restoredUser() {
    await PDS.loadConfig();
    const auth = PDS.auth();
    if (!auth) throw new Error("Sign-in is unavailable. Check the Firebase configuration.");
    return new Promise((resolve, reject) => {
        const unsubscribe = auth.onAuthStateChanged(user => {
            unsubscribe();
            resolve(user);
        }, reject);
    });
}

async function loadAccount(user) {
    const profile = await apiFetch("/api/auth/me", { cache: "no-store" });
    if (profile.uid !== user.uid || PDS.auth().currentUser?.uid !== user.uid) {
        throw new Error("The signed-in account changed. Please sign in again.");
    }
    return profile;
}

async function registerProfile(user, displayName, role, code) {
    if (PDS.auth().currentUser?.uid !== user.uid) {
        throw new Error("The signed-in account changed. Please sign in again.");
    }
    const profile = await apiFetch("/api/auth/register-profile", {
        method: "POST",
        json: { role, display_name: displayName, code },
    });
    // Firestore already holds the name and role. Sync the Firebase client too.
    try {
        await user.updateProfile({ displayName });
        await user.getIdToken(true);
    } catch (_) { /* The server can still resolve the saved profile. */ }
    return profile;
}

async function logoutUser() {
    const auth = PDS.auth();
    if (auth) await auth.signOut();
    window.location.replace("index.html");
}

async function requireAuth(expectedRole) {
    try {
        const user = await restoredUser();
        if (!user) {
            window.location.replace("index.html");
            return null;
        }
        const profile = await loadAccount(user);
        if (profile.role !== expectedRole) {
            window.location.replace(dashboardFor(profile.role));
            return null;
        }
        // A sign-in or sign-out in another tab must also switch this dashboard.
        PDS.auth().onAuthStateChanged(next => {
            if (next?.uid !== user.uid) window.location.replace("index.html");
        });
        document.body.classList.remove("checking-account");
        return profile;
    } catch (error) {
        let status = document.getElementById("accountStatus");
        if (!status) {
            status = document.createElement("p");
            status.id = "accountStatus";
            status.className = "dash-main";
            status.setAttribute("role", "status");
            document.body.prepend(status);
        }
        status.textContent = "Could not load your account. " + error.message + " ";
        const retry = document.createElement("button");
        retry.className = "link-btn";
        retry.textContent = "Retry";
        retry.onclick = () => window.location.reload();
        const signOut = document.createElement("button");
        signOut.className = "link-btn";
        signOut.textContent = "Sign out";
        signOut.onclick = logoutUser;
        status.append(retry, signOut);
        return null;
    }
}

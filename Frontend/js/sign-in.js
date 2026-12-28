const loginForm = document.getElementById("loginForm");
const loginEmail = document.getElementById("loginEmail");
const loginPassword = document.getElementById("loginPassword");
const resetForm = document.getElementById("resetForm");
const resetEmail = document.getElementById("resetEmail");
const registerForm = document.getElementById("registerForm");
const tabLogin = document.getElementById("tabLogin");
const tabRegister = document.getElementById("tabRegister");
const authMessage = document.getElementById("authMessage");
const retryAccount = document.getElementById("retryAccount");
const switchAccount = document.getElementById("switchAccount");
const regName = document.getElementById("regName");
const regEmail = document.getElementById("regEmail");
const regPassword = document.getElementById("regPassword");
const regCode = document.getElementById("regCode");
let pendingUser = null;

function setPasswordVisible(button, visible) {
    const input = document.getElementById(button.getAttribute("aria-controls"));
    input.type = visible ? "text" : "password";
    button.textContent = visible ? "Hide" : "Show";
    button.setAttribute("aria-label", visible ? "Hide password" : "Show password");
}

const passwordToggles = document.querySelectorAll(".password-toggle");
passwordToggles.forEach(button => {
    const input = document.getElementById(button.getAttribute("aria-controls"));
    button.onclick = () => setPasswordVisible(button, input.type === "password");
});

function showForm(form) {
    passwordToggles.forEach(button => setPasswordVisible(button, false));
    authMessage.style.display = "none";
    retryAccount.hidden = true;
    document.querySelector(".tabs").hidden = form === resetForm || !!pendingUser;
    tabLogin.classList.toggle("active", form === loginForm);
    tabRegister.classList.toggle("active", form === registerForm);
    loginForm.hidden = form !== loginForm;
    registerForm.hidden = form !== registerForm;
    resetForm.hidden = form !== resetForm;
}

function authErrorMessage(err) {
    switch (err.code) {
        case "auth/invalid-credential":
        case "auth/invalid-login-credentials":
        case "auth/wrong-password":
        case "auth/user-not-found":
            return "The email or password didn’t match. Check the email you registered with, or select “Forgot password?” to reset your password.";
        case "auth/invalid-email":
            return "Enter a valid email address.";
        case "auth/email-already-in-use":
            return "This email already has an account. Sign in to continue setup or select “Forgot password?” for help.";
        case "auth/weak-password":
            return "Choose a stronger password with at least 6 characters.";
        case "auth/too-many-requests":
            return "Too many attempts. Wait a few minutes before trying again.";
        case "auth/network-request-failed":
            return "Couldn’t reach Firebase. Check your connection and try again.";
        case "auth/user-disabled":
            return "This account is disabled. Contact your administrator.";
        default:
            return err.code?.startsWith("auth/") ? "Authentication failed. Please try again." : err.message;
    }
}

function updateCodeField() {
    const authority = registerForm.elements.regRole.value === "government_authority";
    document.getElementById("authorityCodeField").style.display = authority ? "block" : "none";
    regCode.required = authority;
    if (!authority) regCode.value = "";
}

// A Firebase account may exist even if the original profile request failed.
// Finish that same account without asking for its password a second time.
function finishSetup(user) {
    pendingUser = user;
    showForm(registerForm);
    document.getElementById("setupNote").hidden = false;
    switchAccount.hidden = false;
    regName.value = regName.value.trim() || user.displayName || "";
    regEmail.value = user.email;
    regEmail.readOnly = true;
    regPassword.value = "";
    regPassword.disabled = true;
    regPassword.closest(".password-field").hidden = true;
    document.querySelector('label[for="regPassword"]').hidden = true;
    registerForm.querySelector('[type="submit"]').textContent = "Finish registration";
    updateCodeField();
}

async function openAccount(user) {
    const profile = await loadAccount(user);
    if (profile.role == null) {
        regName.value = profile.display_name || user.displayName || "";
        registerForm.elements.regRole.value = "";
        finishSetup(user);
        return;
    }
    window.location.replace(dashboardFor(profile.role));
}

async function runAuth(action) {
    // Wait for session restoration before accepting a new sign-in or registration.
    const controls = document.querySelectorAll(".auth-card button");
    controls.forEach(button => button.disabled = true);
    authMessage.style.display = "none";
    retryAccount.hidden = true;
    try {
        await action();
    } catch (err) {
        if (err.code === "auth/email-already-in-use") {
            // The Firebase account can survive an interrupted profile request.
            showForm(loginForm);
            loginEmail.value = regEmail.value.trim();
            loginPassword.value = "";
            regPassword.value = "";
            regCode.value = "";
        }
        authMessage.className = "error-message";
        authMessage.textContent = authErrorMessage(err);
        authMessage.style.display = "block";
        const user = PDS.auth()?.currentUser;
        switchAccount.hidden = !user;
        retryAccount.hidden = !user || err.status !== 503;
    } finally {
        controls.forEach(button => button.disabled = false);
    }
}

tabLogin.onclick = () => showForm(loginForm);
tabRegister.onclick = () => showForm(registerForm);
retryAccount.onclick = () => runAuth(restoreAccount);
switchAccount.onclick = logoutUser;
registerForm.elements.regRole.forEach(input => input.onchange = updateCodeField);
if (location.hash === "#register") showForm(registerForm);
if (location.hash === "#reset") showForm(resetForm);
updateCodeField();

loginForm.onsubmit = event => {
    event.preventDefault();
    runAuth(async () => {
        // Spaces can be part of a valid password. Only trim the email address.
        const cred = await PDS.auth().signInWithEmailAndPassword(loginEmail.value.trim(), loginPassword.value);
        loginPassword.value = "";
        await openAccount(cred.user);
    });
};

registerForm.onsubmit = event => {
    event.preventDefault();
    runAuth(async () => {
        const role = registerForm.elements.regRole.value;
        const name = regName.value.trim();
        const code = role === "government_authority" ? regCode.value.trim() : null;
        if (!name) throw new Error("Enter your full name.");
        if (!role) throw new Error("Choose your account type.");
        if (role === "government_authority" && !code) throw new Error("Enter the authority signup code.");
        if (!pendingUser) {
            const cred = await PDS.auth().createUserWithEmailAndPassword(regEmail.value.trim(), regPassword.value);
            finishSetup(cred.user);
        }
        const profile = await registerProfile(pendingUser, name, role, code);
        window.location.replace(dashboardFor(profile.role));
    });
};

document.getElementById("forgotBtn").onclick = () => {
    resetEmail.value = loginEmail.value.trim();
    showForm(resetForm);
    resetEmail.focus();
};

document.getElementById("backToLogin").onclick = () => {
    showForm(loginForm);
    loginEmail.focus();
};

resetForm.onsubmit = event => {
    event.preventDefault();
    runAuth(async () => {
        const email = resetEmail.value.trim();
        try {
            await PDS.auth().sendPasswordResetEmail(email);
        } catch (err) {
            // Keep the same response even on projects without email privacy enabled.
            if (err.code !== "auth/user-not-found") throw err;
        }
        showForm(loginForm);
        loginEmail.value = email;
        loginPassword.value = "";
        authMessage.className = "success-note";
        authMessage.textContent = "If this email is registered, check your inbox and spam folder for a reset link. Then sign in with your new password.";
        authMessage.style.display = "block";
        loginPassword.focus();
    });
};

async function restoreAccount() {
    const user = await restoredUser();
    if (user) await openAccount(user);
}

runAuth(restoreAccount);

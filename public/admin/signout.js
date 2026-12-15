// SmartWattch Admin — "Sign out?" confirmation.
// Load after admin.js on every admin page:  <script src="signout.js"></script>
// The sign-out button in the header (#outBtn) opens it. After signing out,
// the admin sign-in page shows "You've been signed out."
// (If this file is missing, admin.js still signs out with its built-in dialog.)
(function () {
  if (!window.SW) return;

  window.swAdminSignOut = function () {
    const m = SW.openModal(`
      <h2>Sign out?</h2>
      <p class="sub">You’ll be returned to the admin sign-in page. Any unsaved changes on this screen will be lost.</p>
      <div class="mact">
        <button class="btn ghost" data-stay>Stay signed in</button>
        <button class="btn" data-out>Sign out</button>
      </div>`);
    m.querySelector('[data-stay]').onclick = SW.closeModal;
    m.querySelector('[data-stay]').focus();
    m.querySelector('[data-out]').onclick = async (e) => {
      e.currentTarget.disabled = true;
      e.currentTarget.textContent = 'Signing out…';
      try { await SW.api('/auth/logout', { method: 'POST', noRedirect: true }); } catch (err) {}
      localStorage.removeItem(SW.TOKEN_KEY);
      try { sessionStorage.setItem('smartwattch_admin_signed_out', '1'); } catch (err) {}
      window.location.href = 'login.html';
    };
  };
})();
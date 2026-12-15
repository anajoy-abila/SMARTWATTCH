// SmartWattch — sign-out confirmation for the user pages.
// Load it on every user page that has a sign-out button:  <script src="signout.js"></script>
// Any button with id="btn-logout" opens it. After signing out, the login page shows
// "You've been signed out."
// (If this file is missing, each page still signs out with its built-in copy.)
(function () {
  function close() {
    const bg = document.getElementById('sw-signout');
    if (bg) bg.remove();
    document.removeEventListener('keydown', onKey);
  }
  function onKey(e) { if (e.key === 'Escape') close(); }

  function signOut() {
    localStorage.removeItem('smartwattch_token');
    localStorage.removeItem('smartwattch_user');
    try { sessionStorage.setItem('smartwattch_signed_out', '1'); } catch (e) {}
    window.location.href = 'login.html';
  }

  window.swConfirmSignOut = function () {
    if (document.getElementById('sw-signout')) return;
    const bg = document.createElement('div');
    bg.id = 'sw-signout';
    bg.className = 'so-bg';
    bg.innerHTML =
      '<div class="so-box user-modal" role="dialog" aria-modal="true" aria-labelledby="so-title">' +
        '<h3 id="so-title">Are you sure you want to sign out?</h3>' +
        '<p>You’ll be returned to the sign-in page. Any unsaved changes on this screen will be lost.</p>' +
        '<div class="so-act">' +
          '<button type="button" class="so-btn ghost" data-stay>Cancel</button>' +
          '<button type="button" class="so-btn" data-out>Sign out</button>' +
        '</div>' +
      '</div>';
    bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
    bg.querySelector('[data-stay]').addEventListener('click', close);
    bg.querySelector('[data-out]').addEventListener('click', signOut);
    document.body.appendChild(bg);
    document.addEventListener('keydown', onKey);
    bg.querySelector('[data-stay]').focus();
  };

  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.getElementById('btn-logout');
    if (btn) btn.addEventListener('click', (e) => { e.preventDefault(); window.swConfirmSignOut(); });
  });
})();
(function () {
  const light = (localStorage.getItem('smartwattch_admin_theme') || 'light') === 'light';
  if (light) document.documentElement.classList.add('admin-light-first-paint');
})();

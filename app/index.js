import { sb, $ } from './common.js';

const msg = (t, bad) => { $('#authMsg').textContent = t; $('#authMsg').style.color = bad ? '#ff5a5a' : ''; };

async function render() {
  if (!sb) { $('#authBox').classList.add('hide'); return; }
  const { data } = await sb.auth.getSession();
  const u = data.session && data.session.user;
  $('#authOut').classList.toggle('hide', !!u);
  $('#authIn').classList.toggle('hide', !u);
  if (u) $('#who').textContent = u.email;
}

$('#btnIn').onclick = async () => {
  msg('Signing in…');
  const { error } = await sb.auth.signInWithPassword({ email: $('#email').value.trim(), password: $('#pass').value });
  if (error) msg(error.message, true); else { msg(''); render(); }
};
$('#btnUp').onclick = async () => {
  const email = $('#email').value.trim(), password = $('#pass').value;
  if (password.length < 8) { msg('Use a password of at least 8 characters.', true); return; }
  msg('Creating account…');
  const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + '/' } });
  if (error) { msg(error.message, true); return; }
  if (data.session) { msg('Account created.'); render(); }
  else msg('Check your email and tap the confirmation link, then come back here and Sign in.');
};
$('#btnOut').onclick = async () => { await sb.auth.signOut(); render(); };
sb && sb.auth.onAuthStateChange(() => render());
render();

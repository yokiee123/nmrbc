import { esc } from './views.mjs';

const $ = (id) => document.getElementById(id);
const login = $('login');
const usernameField = `<label>Username<input name="username" required autocapitalize="none"
  autocomplete="username" spellcheck="false" maxlength="32" minlength="3"
  pattern="[a-zA-Z0-9][a-zA-Z0-9_.\\-]{2,31}" aria-describedby="username-help"></label>
  <p id="username-help" class="hint">Use 3 to 32 letters, numbers, periods, underscores or hyphens. Start with a letter or number.</p>`;
const messages = `<p class="error" id="auth-error" role="alert" hidden></p>`;
const passwordField = (isNew = false) => `<label>${isNew ? 'New password' : 'Password'}
  <span class="password"><input type="password" name="password" required
  autocomplete="${isNew ? 'new' : 'current'}" ${isNew ? 'minlength="10" maxlength="72"' : ''}>
  <button id="reveal" type="button" aria-label="Show password">Show</button></span></label>`;
const formatTime = (stamp) =>
  new Date(stamp).toLocaleString('en-PH', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }) + ' PH';
const labels = {
  pending: 'Pending',
  invited: 'Awaiting setup',
  active: 'Active',
  suspended: 'Suspended',
  declined: 'Declined',
};
const actions = {
  pending: [
    ['approve', 'Approve'],
    ['decline', 'Decline'],
  ],
  invited: [
    ['replace', 'Replace link'],
    ['decline', 'Cancel invite'],
  ],
  active: [['suspend', 'Suspend']],
  suspended: [['restore', 'Restore']],
  declined: [],
};
const explanations = {
  approve: 'Verify this is the right staff member before sharing the setup link.',
  replace: 'The old setup link will stop working immediately.',
  decline: 'This closes the request and invalidates any unused link.',
  suspend: 'This stops report entry. The public report stays visible.',
  restore: 'This allows the staff member to enter and edit reports again.',
};

export function setupAccounts({ client, showSample, toast, onAccess, showText }) {
  let identity = null,
    sequence = 0,
    busy = false;
  const close = () => {
    login.close();
    login.replaceChildren();
  };
  login.oncancel = (event) => {
    event.preventDefault();
    if (!busy) close();
  };
  function panel(title, body, focus) {
    login.className = '';
    login.innerHTML = `<header class="dialog-head flex between"><h2 id="login-heading">${esc(title)}</h2>
      <button type="button" id="dismiss">Close</button></header>
      <div class="dialog-content login-body">${body}</div>`;
    $('dismiss').onclick = close;
    if (!login.open) login.showModal();
    if (focus) login.querySelector(focus)?.focus();
  }
  function setBusy(value) {
    busy = value;
    login.querySelectorAll('button, input').forEach((b) => (b.disabled = value));
  }
  const error = (message) => showText($('auth-error'), message);
  function bindForm(task) {
    const form = login.querySelector('form');
    const reveal = $('reveal');
    if (reveal)
      reveal.onclick = () => {
        const visible = form.elements.password.type === 'password';
        form.elements.password.type = visible ? 'text' : 'password';
        reveal.textContent = visible ? 'Hide' : 'Show';
        reveal.setAttribute('aria-label', reveal.textContent + ' password');
      };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (busy) return;
      error('');
      const values = Object.fromEntries(new FormData(form));
      setBusy(true);
      try {
        await task(values);
      } catch {
        if (form.isConnected)
          error('Could not complete this request. Check your connection and try again.');
      } finally {
        setBusy(false);
        if (form.elements.password) form.elements.password.value = '';
        if (form.elements.repeat) form.elements.repeat.value = '';
        if (form.elements.password?.type === 'text') reveal.click();
      }
    };
  }
  function forget() {
    sequence++;
    identity = null;
    onAccess(null);
  }
  async function endSession(message = '') {
    forget();
    if (login.open) close();
    $('open-login').disabled = true;
    try {
      const { error: failure } = await client.auth.signOut({ scope: 'local' });
      if (failure) throw failure;
      if (message) toast(message);
    } catch {
      toast('Sign-out could not be confirmed. Check your connection and reload.');
    } finally {
      $('open-login').disabled = false;
    }
  }
  async function verify(session, ticket) {
    if (!session || ticket !== sequence) return;
    const { data: role, error: failure } = await client.rpc('briefer_access');
    if (ticket !== sequence) return;
    if (failure || !['admin', 'active'].includes(role)) {
      const reason = failure
        ? 'Could not verify your account. Try again.'
        : role === 'suspended'
          ? 'Your Briefer account is suspended. Contact an administrator.'
          : 'An approved Briefer account or administrator account is required.';
      await client.auth.signOut({ scope: 'local' });
      if (login.open && $('auth-error')) error(reason);
      else toast(reason);
      return;
    }
    identity = session.user.id;
    if (login.open) close();
    onAccess({ role });
  }
  function signIn(entered = '', note = '') {
    panel(
      'Sign in to Briefer',
      `
      ${note ? '<p class="notice" role="status">' + esc(note) + '</p>' : ''}
      <form id="signin">
        <label>Briefer username or admin email<input name="login" autocomplete="username"
          required autocapitalize="none" spellcheck="false" maxlength="254" value="${esc(entered)}"></label>
        ${passwordField()}${messages}
        <button id="submit" class="primary">Sign in</button>
      </form>
      <div class="flex login-links"><button class="text" id="request">Request an account</button>
        <button class="text" id="sample">View sample report</button></div>`,
      entered ? '[name=password]' : '[name=login]',
    );
    $('request').onclick = request;
    $('sample').onclick = () => {
      close();
      showSample();
    };
    bindForm(async ({ login: name, password }) => {
      const ticket = ++sequence;
      let email = name.trim().toLowerCase();
      const denied =
        'Check your username or admin email and password. New staff must complete the private setup link first.';
      if (!email.includes('@')) {
        const lookup = await client.rpc('briefer_login', { p_username: email });
        if (lookup.error) throw lookup.error;
        if (!lookup.data) return error(denied);
        email = lookup.data;
      }
      const { data, error: failure } = await client.auth.signInWithPassword({ email, password });
      if (failure) {
        if (failure.status === 429)
          return error('Too many attempts. Wait a few minutes before signing in.');
        return error(
          failure.status === 400 ? denied : 'Sign-in failed. Check your connection and try again.',
        );
      }
      await verify(data.session, ticket);
    });
  }
  function request() {
    panel(
      'Request a Briefer account',
      `
      <p>Only approved staff can enter reports. Your administrator will share a private link for setting your password.</p>
      <form id="request-form"><label>Full name<input name="fullname" required autocomplete="name"
        minlength="2" maxlength="90"></label>${usernameField}${messages}
        <button class="primary" type="submit">Send request</button></form>
      <button id="back" class="text">Back to sign in</button>`,
      '[name=fullname]',
    );
    $('back').onclick = () => signIn();
    bindForm(async ({ username, fullname }) => {
      const name = username.trim().toLowerCase();
      const result = await client.rpc('briefer_request_account', {
        p_username: name,
        p_full_name: fullname.trim(),
      });
      if (result.error) {
        const code = result.error.code;
        if (code === 'PT409')
          return error(
            'That username is taken or pending review. Choose another username or contact your administrator.',
          );
        if (code === 'P0001') return error('Too many requests. Please wait and try again.');
        if (code === '22023') return error('Check your full name and username.');
        throw result.error;
      }
      panel(
        'Waiting for approval',
        `
        <p>Your request for <b>${esc(name)}</b> has been sent to Briefer administrators.</p>
        <p>After approval, an administrator will share your private setup link. Use it to set your password before signing in.</p>
        <button id="done" class="primary">Back to report</button>`,
      );
      $('done').onclick = close;
    });
  }
  async function setup(code) {
    panel('Set up your Briefer account', '<p role="status">Checking the setup link…</p>');
    const loading = login.querySelector('p');
    const { data: name, error: failure } = await client.rpc('briefer_invitation', { p_code: code });
    if (!loading.isConnected) return;
    if (failure || !name) {
      panel(
        'Account setup',
        failure
          ? '<p>Could not check your link. Reopen the original link when you are online.</p>'
          : '<p>This setup link has expired, has already been used or was replaced. Sign in if you already set your password, or ask an administrator for a new link.</p>',
      );
      return;
    }
    panel(
      'Set up your Briefer account',
      `
      <p>Briefer username <b>${esc(name)}</b></p>
      <form id="setup-form">
        ${passwordField(true)}
        <p class="hint">Use at least 10 characters. Choose a password you do not use elsewhere.</p>
        <label>Confirm password<input required type="password" autocomplete="new-password" name="repeat" maxlength="72"></label>
        ${messages}<button class="primary">Set password</button>
      </form>`,
      '[name=password]',
    );
    bindForm(async ({ password, repeat }) => {
      if (password !== repeat) return error('Passwords do not match. Enter both again.');
      if (password.trim().length < 10 || new TextEncoder().encode(password).length > 72)
        return error('Use at least 10 characters and at most 72 bytes.');
      const result = await client.functions.invoke('briefer-activate', { body: { code, password } });
      if (result.error || result.data?.result !== 'active') {
        const status = result.error?.context?.status;
        if (status === 403)
          return error(
            'This link is unavailable. If setup is already in progress, wait two minutes. Otherwise ask for a new link.',
          );
        if (status === 400) return error('Please choose a stronger password and try again.');
        return error(
          'Setup could not be confirmed. Try signing in. If needed, reopen the original link in two minutes.',
        );
      }
      signIn(name, 'Your Briefer account is active. Sign in to enter reports.');
    });
  }
  const admin = $('accounts');
  let filter = 'pending';
  async function reviewList(success = '') {
    if (!identity) return;
    panel('Briefer accounts', '<p role="status">Loading account requests…</p>');
    const loading = login.querySelector('p');
    const { data: rows, error: failure } = await client.rpc('briefer_accounts');
    if (!loading.isConnected || !identity) return;
    if (failure || !Array.isArray(rows)) {
      panel(
        'Briefer accounts',
        '<p class="error">Accounts could not be loaded. Check your administrator access and try again.</p>',
      );
      return;
    }
    const render = () => {
      const filtered = rows.filter((a) => a.status === filter);
      const tabs = Object.entries(labels)
        .map(
          ([value, label]) =>
            `<button data-filter="${value}" aria-pressed="${filter === value}">${label} (${rows.filter((a) => a.status === value).length})</button>`,
        )
        .join('');
      const list = filtered
        .map(
          (a, i) => `<div class="account flex between">
        <div class="identity"><b>${esc(a.full_name)}</b> · ${esc(a.username)}
          <p class="hint">Requested ${esc(formatTime(a.requested_at))}</p>
          ${a.expires_at ? '<p class="hint">Link ' + (Date.parse(a.expires_at) < Date.now() ? 'expired ' : 'expires ') + esc(formatTime(a.expires_at)) + '</p>' : ''}
        </div>
        <div class="flex">${actions[a.status]
          .map(
            ([action, label]) =>
              `<button data-action="${action}" data-index="${i}" class="${action === 'approve' ? 'primary' : ''}">${label}</button>`,
          )
          .join('')}</div>
      </div>`,
        )
        .join('');
      panel(
        'Briefer accounts',
        `
        <p>Confirm each person’s identity before approval. These accounts can enter Briefer reports only.</p>
        ${success ? '<p class="notice" role="status">' + esc(success) + '</p>' : ''}
        <div class="flex review-tools">${tabs}</div>
        <div>${list || '<p>No accounts in this group.</p>'}</div>
        ${messages}<button class="text" id="refresh-accounts">Refresh accounts</button>`,
      );
      login.className = 'manage';
      $('refresh-accounts').onclick = () => reviewList();
      login.querySelectorAll('[data-filter]').forEach(
        (b) =>
          (b.onclick = () => {
            filter = b.dataset.filter;
            success = '';
            render();
          }),
      );
      login.querySelectorAll('[data-action]').forEach(
        (b) =>
          (b.onclick = async () => {
            const a = filtered[Number(b.dataset.index)],
              action = b.dataset.action;
            if (
              !confirm(
                b.textContent +
                  ' for ' +
                  a.full_name +
                  ' (' +
                  a.username +
                  ')?\n' +
                  explanations[action],
              )
            )
              return;
            try {
              setBusy(true);
              const result = await client.rpc('briefer_review', {
                p_id: a.id,
                p_version: a.version,
                p_action: action,
              });
              if (!b.isConnected || !identity) return;
              if (result.error || !result.data)
                return error(
                  'Could not update this request. Refresh the account list and check its current status.',
                );
              if (result.data.setup_code) return share(a, result.data);
              await reviewList(a.username + ' · ' + labels[result.data.status]);
            } catch {
              if (b.isConnected) error('Update could not be confirmed. Refresh the account list.');
            } finally {
              setBusy(false);
            }
          }),
      );
    };
    render();
  }
  function share(a, result) {
    const base =
      location.hostname === 'nmrbc.vercel.app'
        ? 'https://nmrbc-briefer.vercel.app/'
        : location.origin + location.pathname;
    const url = base + '#setup=' + result.setup_code;
    panel(
      'Private setup link',
      `<p>Share only with <b>${esc(a.full_name)}</b> (${esc(a.username)}).</p>
      <p>This link works once and expires ${esc(formatTime(result.expires_at))}. Copy it before closing. You can replace it under <b>Awaiting setup</b>.</p>
      <label>Setup link<input id="private-link" readonly autocomplete="off" value="${esc(url)}"></label>
      <button class="primary" id="copy-link">Copy setup link</button>
      <p role="status" id="copy-status" hidden></p>
      <button id="return-list">Back to accounts</button>`,
    );
    $('copy-link').onclick = async () => {
      const field = $('private-link'),
        status = $('copy-status');
      field.select();
      try {
        await navigator.clipboard.writeText(url);
        showText(status, 'Link copied.');
      } catch {
        showText(status, 'The link is selected. Copy it manually.');
      }
    };
    $('return-list').onclick = () => reviewList();
  }
  admin.onclick = () => {
    filter = 'pending';
    reviewList();
  };
  $('open-login').onclick = () => signIn();
  $('logout').onclick = () => endSession();
  client.auth.onAuthStateChange((event, session) => {
    if (
      identity &&
      (event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && session && session.user.id !== identity))
    ) {
      forget();
      if (login.open) close();
    }
  });
  return {
    endSession,
    async restore() {
      if (busy) return;
      const ticket = ++sequence;
      const params = new URLSearchParams(location.hash.slice(1));
      if (params.has('setup')) {
        history.replaceState(null, '', location.pathname + location.search);
        const code = params.get('setup');
        if (!/^[a-f0-9]{64}$/.test(code))
          return panel(
            'Account setup',
            '<p>Invalid setup link. Ask an administrator for a replacement.</p>',
          );
        const { data } = await client.auth.getSession();
        if (data.session) {
          if (!identity) await verify(data.session, ticket);
          if (identity) {
            panel(
              'Sign out before setup',
              '<p>Another account is signed in on this browser. Sign out to set up your new account.</p><button id="setup-signout">Sign out and continue</button>',
            );
            $('setup-signout').onclick = async () => {
              await endSession();
              if (!(await client.auth.getSession()).data.session) await setup(code);
            };
            return;
          }
        }
        return setup(code);
      }
      try {
        const { data, error } = await client.auth.getSession();
        if (error) throw error;
        if (data.session) await verify(data.session, ticket);
      } catch {
        toast('Your saved sign-in could not be checked. Sign in again to enter reports.');
      }
    },
  };
}

// SpaceNav Content Script: login credential capture + safe autofill + inline multi-account dropdown

interface FillCredentialsMessage {
  type: 'VAULT_FILL_CREDENTIALS';
  username: string;
  password: string;
  totpCode?: string;
}

interface ExistingCaptureTarget {
  id: string;
  title: string;
  username: string;
}

interface CaptureCheckResponse {
  ok?: boolean;
  action?: 'none' | 'create' | 'update' | 'choice';
  entryId?: string;
  isSameUser?: boolean;
  title?: string;
  host?: string;
  existingEntries?: ExistingCaptureTarget[];
}

interface MatchedCredential {
  entry: {
    id: string;
    title: string;
    username: string;
    password: string;
    hasTotp?: boolean;
    lastUsedAt?: number;
  };
  score: number;
  matchedUri: string;
}

interface QueryUrlResponse {
  ok?: boolean;
  matches?: MatchedCredential[];
  autoFillEnabled?: boolean;
}

const BANNER_HOST_ID = 'spacenav-vault-capture-host';
const DROPDOWN_HOST_ID = 'spacenav-vault-dropdown-host';

let cachedMatches: MatchedCredential[] = [];
let cachedMatchesUrl = '';
let cachedAutoFillEnabled = true;
let autoFilledKey = '';
let activeAnchorInput: HTMLInputElement | null = null;
let dropdownSelectedIndex = 0;

function isVisibleInput(input: HTMLInputElement): boolean {
  if (input.disabled || input.readOnly) return false;
  if (input.type === 'hidden') return false;
  const style = window.getComputedStyle(input);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  const rect = input.getBoundingClientRect();
  return rect.width > 4 && rect.height > 4;
}

function findPasswordInputs(root: ParentNode = document): HTMLInputElement[] {
  return [...root.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(isVisibleInput);
}

function isUsernameCandidate(input: HTMLInputElement): boolean {
  if (!isVisibleInput(input)) return false;
  const t = (input.type || 'text').toLowerCase();
  if (!['text', 'email', 'tel', 'url', 'search'].includes(t)) return false;
  const hint = `${input.name} ${input.id} ${input.autocomplete} ${input.placeholder} ${input.getAttribute('aria-label') ?? ''}`.toLowerCase();
  if (/(captcha|verify|otp|code|sms|search|query)/.test(hint)) return false;
  return true;
}

function findUsernameInputNear(passwordInput: HTMLInputElement): HTMLInputElement | null {
  const scope: ParentNode = passwordInput.form ?? passwordInput.closest('form, [role="dialog"], main, section') ?? document;
  const allInputs = [...scope.querySelectorAll<HTMLInputElement>('input')];
  const pwIndex = allInputs.indexOf(passwordInput);

  const explicit = allInputs.find(
    el => isUsernameCandidate(el) && /(username|email)/.test((el.autocomplete || '').toLowerCase()),
  );
  if (explicit) return explicit;

  if (pwIndex > 0) {
    for (let i = pwIndex - 1; i >= 0; i -= 1) {
      if (isUsernameCandidate(allInputs[i])) return allInputs[i];
    }
  }

  return allInputs.find(isUsernameCandidate) ?? null;
}

function findLoginFieldPairs(root: ParentNode = document): Array<{ userInput: HTMLInputElement | null; pwInput: HTMLInputElement }> {
  const pwInputs = findPasswordInputs(root);
  return pwInputs.map(pwInput => ({
    userInput: findUsernameInputNear(pwInput),
    pwInput,
  }));
}

/** Set value on an input in a way that React/Vue/Angular controlled inputs detect. */
function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const proto = Object.getPrototypeOf(input) as HTMLInputElement;
  const descriptor =
    Object.getOwnPropertyDescriptor(proto, 'value')
    ?? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  if (descriptor?.set) {
    descriptor.set.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
}

function findOtpInput(root: ParentNode = document): HTMLInputElement | null {
  const inputs = [...root.querySelectorAll<HTMLInputElement>('input')].filter(isVisibleInput);
  return (
    inputs.find(el => (el.autocomplete || '').toLowerCase() === 'one-time-code')
    ?? inputs.find(el => {
      const t = (el.type || 'text').toLowerCase();
      if (!['text', 'tel', 'number'].includes(t)) return false;
      const hint = `${el.name} ${el.id} ${el.placeholder} ${el.getAttribute('aria-label') ?? ''}`.toLowerCase();
      return /(totp|2fa|mfa|authenticator|otp|one[-_ ]?time|验证码|动态码)/.test(hint);
    })
    ?? null
  );
}

function showMiniToast(text: string): void {
  const id = 'spacenav-vault-mini-toast';
  document.getElementById(id)?.remove();
  const host = document.createElement('div');
  host.id = id;
  host.style.position = 'fixed';
  host.style.top = '16px';
  host.style.right = '16px';
  host.style.zIndex = '2147483647';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<div style="padding:8px 13px;border-radius:10px;background:#1d2024;color:#eceef0;border:1px solid rgba(74,163,139,0.55);box-shadow:0 10px 28px rgba(0,0,0,0.42);font:12.5px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC',sans-serif;">${text}</div>`;
  document.documentElement.appendChild(host);
  window.setTimeout(() => {
    if (document.getElementById(id) === host) host.remove();
  }, 3200);
}

function fillCredentials(
  username: string,
  password: string,
  anchor?: HTMLInputElement | null,
  totpCode?: string,
): { ok: boolean; filledUsername: boolean; filledPassword: boolean; filledOtp: boolean } {
  let pwInput: HTMLInputElement | null = null;
  let userInput: HTMLInputElement | null = null;

  if (anchor) {
    if (anchor.type === 'password') {
      pwInput = anchor;
      userInput = findUsernameInputNear(pwInput);
    } else {
      userInput = anchor;
      const scope: ParentNode = anchor.form ?? anchor.closest('form, [role="dialog"], main, section') ?? document;
      pwInput = findPasswordInputs(scope)[0] ?? findPasswordInputs(document)[0] ?? null;
    }
  } else {
    pwInput = findPasswordInputs()[0] ?? null;
    if (pwInput) userInput = findUsernameInputNear(pwInput);
  }

  let filledUsername = false;
  let filledPassword = false;
  let filledOtp = false;

  if (userInput && username) {
    setNativeInputValue(userInput, username);
    filledUsername = true;
  }
  if (pwInput && password) {
    setNativeInputValue(pwInput, password);
    filledPassword = true;
  }

  if (totpCode) {
    const otpInput = findOtpInput();
    if (otpInput) {
      setNativeInputValue(otpInput, totpCode);
      filledOtp = true;
    }
  }

  // Fallback for multi-step login page where only username input is visible
  if (!filledUsername && !filledPassword && !filledOtp && username) {
    const candidate = [...document.querySelectorAll<HTMLInputElement>('input')].find(isUsernameCandidate);
    if (candidate) {
      setNativeInputValue(candidate, username);
      filledUsername = true;
    }
  }

  return { ok: filledUsername || filledPassword || filledOtp, filledUsername, filledPassword, filledOtp };
}

/* ==================== Inline Multi-Account Dropdown ==================== */

function hideDropdown(): void {
  document.getElementById(DROPDOWN_HOST_ID)?.remove();
  activeAnchorInput = null;
}

function positionDropdownHost(hostEl: HTMLElement, anchor: HTMLInputElement): void {
  const rect = anchor.getBoundingClientRect();
  const width = Math.max(260, Math.min(340, rect.width));
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  const spaceBelow = window.innerHeight - rect.bottom;
  const top = spaceBelow >= 140 ? rect.bottom + 6 : Math.max(8, rect.top - 160);
  hostEl.style.left = `${left}px`;
  hostEl.style.top = `${top}px`;
  hostEl.style.width = `${width}px`;
}

function applyDropdownSelection(match: MatchedCredential, anchor: HTMLInputElement): void {
  fillCredentials(match.entry.username, match.entry.password, anchor);
  autoFilledKey = `${window.location.href}|${match.entry.id}`;
  void chrome.runtime.sendMessage({ type: 'VAULT_MARK_USED', entryId: match.entry.id }).catch(() => undefined);
  hideDropdown();

  if (match.entry.hasTotp) {
    void chrome.runtime
      .sendMessage<{ ok?: boolean; code?: string; formatted?: string; remainingSeconds?: number }>({
        type: 'VAULT_GET_TOTP',
        entryId: match.entry.id,
      })
      .then(async res => {
        if (!res?.ok || !res.code) return;
        const otpInput = findOtpInput();
        if (otpInput) {
          setNativeInputValue(otpInput, res.code);
          showMiniToast(`已自动填入 2FA 验证码 ${res.formatted ?? res.code}`);
        } else {
          try {
            await navigator.clipboard.writeText(res.code);
            showMiniToast(`2FA 验证码 ${res.formatted ?? res.code} 已复制（剩余 ${res.remainingSeconds ?? 30}s）`);
          } catch {}
        }
      })
      .catch(() => undefined);
  }
}

function renderDropdown(anchor: HTMLInputElement, matches: MatchedCredential[]): void {
  if (matches.length === 0) {
    hideDropdown();
    return;
  }
  if (!isVisibleInput(anchor)) {
    hideDropdown();
    return;
  }

  activeAnchorInput = anchor;
  dropdownSelectedIndex = Math.max(0, Math.min(dropdownSelectedIndex, matches.length - 1));

  document.getElementById(DROPDOWN_HOST_ID)?.remove();
  const hostEl = document.createElement('div');
  hostEl.id = DROPDOWN_HOST_ID;
  hostEl.style.position = 'fixed';
  hostEl.style.zIndex = '2147483646';
  positionDropdownHost(hostEl, anchor);

  const shadow = hostEl.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `
    .menu {
      background: #1d2024;
      color: #eceef0;
      border: 1px solid rgba(255,255,255,0.14);
      border-radius: 12px;
      box-shadow: 0 14px 36px rgba(0,0,0,0.48);
      overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 12.5px;
    }
    .menu-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 7px 11px;
      font-size: 11px;
      color: #8f98a8;
      border-bottom: 1px solid rgba(255,255,255,0.08);
      background: rgba(255,255,255,0.03);
    }
    .menu-brand {
      color: #5ec4a8;
      font-weight: 600;
    }
    .list {
      max-height: 220px;
      overflow-y: auto;
      padding: 4px;
    }
    .item {
      width: 100%;
      box-sizing: border-box;
      border: 0;
      background: transparent;
      color: inherit;
      text-align: left;
      padding: 8px 10px;
      border-radius: 8px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .item:hover, .item.active {
      background: rgba(74, 163, 139, 0.2);
    }
    .info {
      min-width: 0;
      flex: 1;
    }
    .user {
      font-weight: 500;
      color: #ffffff;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .title {
      font-size: 11px;
      color: #9ba3b0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .pill {
      font-size: 10.5px;
      color: #5ec4a8;
      background: rgba(74, 163, 139, 0.16);
      padding: 2px 6px;
      border-radius: 999px;
      flex-shrink: 0;
    }
  `;

  const menu = document.createElement('div');
  menu.className = 'menu';

  const head = document.createElement('div');
  head.className = 'menu-head';
  head.innerHTML = `<span class="menu-brand">SpaceNav 自动填充</span><span>${matches.length} 个账号 · ↑↓ 选择</span>`;
  menu.appendChild(head);

  const list = document.createElement('div');
  list.className = 'list';

  matches.forEach((m, index) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `item${index === dropdownSelectedIndex ? ' active' : ''}`;
    btn.dataset.index = String(index);

    const info = document.createElement('div');
    info.className = 'info';
    const userEl = document.createElement('div');
    userEl.className = 'user';
    userEl.textContent = m.entry.username || '（仅密码）';
    const titleEl = document.createElement('div');
    titleEl.className = 'title';
    titleEl.textContent = m.entry.title;
    info.appendChild(userEl);
    info.appendChild(titleEl);
    btn.appendChild(info);

    const pill = document.createElement('span');
    pill.className = 'pill';
    pill.textContent = m.entry.hasTotp ? '2FA · 填充' : index === 0 && matches.length > 1 ? '常用' : '填充';
    btn.appendChild(pill);

    // Use mousedown so focusout on the input does not dismiss before click runs
    btn.addEventListener('mousedown', event => {
      event.preventDefault();
      event.stopPropagation();
      applyDropdownSelection(m, anchor);
    });
    btn.addEventListener('mouseenter', () => {
      dropdownSelectedIndex = index;
      list.querySelectorAll('.item').forEach((el, i) => el.classList.toggle('active', i === index));
    });
    list.appendChild(btn);
  });

  menu.appendChild(list);
  shadow.appendChild(style);
  shadow.appendChild(menu);
  document.documentElement.appendChild(hostEl);
}

/* ==================== Query Vault & Safe Auto-Fill ==================== */

let queryInFlight: Promise<void> | null = null;

async function refreshMatchesForPage(force = false): Promise<MatchedCredential[]> {
  const currentUrl = window.location.href;
  if (!force && cachedMatchesUrl === currentUrl && cachedMatches.length > 0) {
    return cachedMatches;
  }
  if (queryInFlight) {
    await queryInFlight;
    return cachedMatches;
  }
  queryInFlight = (async () => {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'VAULT_QUERY_URL',
        url: currentUrl,
      })) as QueryUrlResponse | undefined;
      if (res?.ok) {
        cachedMatches = Array.isArray(res.matches) ? res.matches : [];
        cachedAutoFillEnabled = res.autoFillEnabled !== false;
        cachedMatchesUrl = currentUrl;
      }
    } catch {
      // Extension context unavailable
    } finally {
      queryInFlight = null;
    }
  })();
  await queryInFlight;
  return cachedMatches;
}

async function tryAutoFillOnPage(): Promise<void> {
  // Security: never silently auto-fill inside cross-origin or nested iframes
  if (window.top !== window) return;

  const pairs = findLoginFieldPairs();
  if (pairs.length === 0) return;

  const matches = await refreshMatchesForPage();
  if (!cachedAutoFillEnabled || matches.length === 0) return;

  const primary = pairs[0];
  const currentKey = `${window.location.href}|${matches[0].entry.id}`;

  if (matches.length === 1) {
    if (autoFilledKey === currentKey) return;
    // Never overwrite fields the user has already typed into
    const userEmpty = !primary.userInput || primary.userInput.value.trim() === '';
    const pwEmpty = primary.pwInput.value === '';
    if (!userEmpty && !pwEmpty) return;

    const entry = matches[0].entry;
    if (primary.userInput && userEmpty && entry.username) {
      setNativeInputValue(primary.userInput, entry.username);
    }
    if (pwEmpty && entry.password) {
      setNativeInputValue(primary.pwInput, entry.password);
    }
    autoFilledKey = currentKey;
    void chrome.runtime.sendMessage({ type: 'VAULT_MARK_USED', entryId: entry.id }).catch(() => undefined);
  } else {
    // Multiple accounts: if an input is already focused, show the picker right away
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && (active === primary.pwInput || active === primary.userInput)) {
      dropdownSelectedIndex = 0;
      renderDropdown(active, matches);
    }
  }
}

function isLoginRelevantInput(input: HTMLInputElement): boolean {
  if (!isVisibleInput(input)) return false;
  if (input.type === 'password') return true;
  if (!isUsernameCandidate(input)) return false;
  // Either paired with a visible password input, or explicit username/email field
  const pairs = findLoginFieldPairs();
  if (pairs.some(p => p.userInput === input)) return true;
  return /(username|email)/.test((input.autocomplete || '').toLowerCase());
}

document.addEventListener(
  'focusin',
  event => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (!isLoginRelevantInput(target)) return;
    void (async () => {
      const matches = await refreshMatchesForPage();
      if (matches.length > 0 && document.activeElement === target) {
        dropdownSelectedIndex = 0;
        renderDropdown(target, matches);
      }
    })();
  },
  true,
);

document.addEventListener(
  'click',
  event => {
    const target = event.target;
    if (target instanceof HTMLInputElement && isLoginRelevantInput(target)) {
      if (cachedMatches.length > 0 && !document.getElementById(DROPDOWN_HOST_ID)) {
        dropdownSelectedIndex = 0;
        renderDropdown(target, cachedMatches);
      }
      return;
    }
    if (activeAnchorInput && target !== activeAnchorInput) {
      hideDropdown();
    }
  },
  true,
);

document.addEventListener(
  'keydown',
  event => {
    if (!activeAnchorInput || !document.getElementById(DROPDOWN_HOST_ID) || cachedMatches.length === 0) return;
    if (event.key === 'Escape') {
      hideDropdown();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      dropdownSelectedIndex = (dropdownSelectedIndex + 1) % cachedMatches.length;
      renderDropdown(activeAnchorInput, cachedMatches);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      dropdownSelectedIndex = (dropdownSelectedIndex - 1 + cachedMatches.length) % cachedMatches.length;
      renderDropdown(activeAnchorInput, cachedMatches);
    } else if (event.key === 'Enter' && event.altKey) {
      event.preventDefault();
      const chosen = cachedMatches[dropdownSelectedIndex];
      if (chosen) applyDropdownSelection(chosen, activeAnchorInput);
    }
  },
  true,
);

window.addEventListener(
  'scroll',
  () => {
    const host = document.getElementById(DROPDOWN_HOST_ID);
    if (host && activeAnchorInput) positionDropdownHost(host, activeAnchorInput);
  },
  true,
);

window.addEventListener('resize', () => {
  const host = document.getElementById(DROPDOWN_HOST_ID);
  if (host && activeAnchorInput) positionDropdownHost(host, activeAnchorInput);
});

// Observe SPA dynamic login form rendering (debounced)
let observeTimer: number | null = null;
const observer = new MutationObserver(() => {
  if (observeTimer !== null) return;
  observeTimer = window.setTimeout(() => {
    observeTimer = null;
    if (cachedMatchesUrl !== window.location.href) {
      cachedMatches = [];
      autoFilledKey = '';
    }
    void tryAutoFillOnPage();
  }, 350);
});

if (document.documentElement) {
  observer.observe(document.documentElement, { childList: true, subtree: true });
}
void tryAutoFillOnPage();

/* ==================== Credential Capture Banner ==================== */

function removeCaptureBanner(): void {
  document.getElementById(BANNER_HOST_ID)?.remove();
}

function showCaptureBanner(params: {
  action: 'create' | 'update' | 'choice';
  url: string;
  title: string;
  host: string;
  username: string;
  password: string;
  entryId?: string;
  isSameUser?: boolean;
  existingEntries?: ExistingCaptureTarget[];
}): void {
  removeCaptureBanner();

  const existingList = params.existingEntries ?? [];
  const isChoice = (params.action === 'choice' || params.action === 'update') && (existingList.length > 0 || Boolean(params.entryId));
  let selectedReplaceId = params.entryId ?? existingList[0]?.id ?? '';

  const hostEl = document.createElement('div');
  hostEl.id = BANNER_HOST_ID;
  hostEl.style.position = 'fixed';
  hostEl.style.top = '16px';
  hostEl.style.right = '16px';
  hostEl.style.zIndex = '2147483647';

  const shadow = hostEl.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `
    .card {
      width: 340px;
      padding: 14px 16px;
      border-radius: 14px;
      background: #1d2024;
      color: #eceef0;
      border: 1px solid rgba(255,255,255,0.12);
      box-shadow: 0 16px 40px rgba(0,0,0,0.45);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 13px;
      line-height: 1.45;
      box-sizing: border-box;
    }
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
    }
    .title {
      font-weight: 600;
      font-size: 13.5px;
      color: #ffffff;
    }
    .close {
      border: 0;
      background: transparent;
      color: #9aa2b1;
      cursor: pointer;
      font-size: 16px;
      line-height: 1;
      padding: 2px 4px;
    }
    .meta {
      font-size: 12px;
      color: #a6aebc;
      margin-bottom: 10px;
      word-break: break-all;
    }
    .meta strong { color: #eceef0; font-weight: 500; }
    .target-row {
      margin-bottom: 12px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 11.5px;
      color: #9ba3b0;
    }
    .target-select {
      width: 100%;
      padding: 6px 8px;
      border-radius: 8px;
      border: 1px solid rgba(255,255,255,0.14);
      background: #141619;
      color: #eceef0;
      font: inherit;
      font-size: 12px;
      outline: none;
    }
    .actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      flex-wrap: wrap;
      gap: 6px;
    }
    button.btn {
      border-radius: 8px;
      padding: 6px 10px;
      font-size: 12px;
      cursor: pointer;
      border: 1px solid rgba(255,255,255,0.14);
      background: transparent;
      color: #d0d6e0;
    }
    button.btn:hover { background: rgba(255,255,255,0.08); }
    button.btn.secondary {
      border-color: rgba(74, 163, 139, 0.45);
      background: rgba(74, 163, 139, 0.14);
      color: #7ae0c4;
    }
    button.btn.secondary:hover { background: rgba(74, 163, 139, 0.24); }
    button.btn.primary {
      border: 0;
      background: #4aa38b;
      color: #ffffff;
      font-weight: 500;
    }
    button.btn.primary:hover { filter: brightness(1.08); }
    button.btn.muted {
      margin-right: auto;
      border: 0;
      padding-left: 2px;
      color: #8c95a5;
    }
  `;

  const card = document.createElement('div');
  card.className = 'card';
  const headingText = isChoice
    ? (params.isSameUser ? '该账号密码已变更：替换或另存？' : '该站点已有记录：存为新账号或替换？')
    : '保存到 SpaceNav 密码库？';

  card.innerHTML = `
    <div class="head">
      <span class="title"></span>
      <button type="button" class="close" aria-label="关闭">×</button>
    </div>
    <div class="meta">
      <div>站点：<strong></strong></div>
      <div>本次账号：<strong></strong></div>
    </div>
    <div class="target-slot"></div>
    <div class="actions">
      <button type="button" class="btn muted" data-act="ignore">不再提示</button>
      <button type="button" class="btn" data-act="dismiss">暂不</button>
      ${isChoice
        ? `<button type="button" class="btn secondary" data-act="save-new">存为新记录</button>
           <button type="button" class="btn primary" data-act="replace">替换已有</button>`
        : `<button type="button" class="btn primary" data-act="save-new">保存</button>`}
    </div>
  `;

  card.querySelector('.title')!.textContent = headingText;
  const strongs = card.querySelectorAll('.meta strong');
  strongs[0].textContent = params.title || params.host;
  strongs[1].textContent = params.username || '（仅密码）';

  if (isChoice && existingList.length > 0) {
    const slot = card.querySelector('.target-slot')!;
    const row = document.createElement('div');
    row.className = 'target-row';
    const label = document.createElement('span');
    label.textContent = existingList.length > 1 ? '若选择替换，将覆盖以下记录（旧密码自动进历史）：' : '若选择替换，将更新已有记录（旧密码自动进历史）：';
    row.appendChild(label);

    if (existingList.length > 1) {
      const sel = document.createElement('select');
      sel.className = 'target-select';
      for (const item of existingList) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = `${item.title} · ${item.username || '（仅密码）'}`;
        if (item.id === selectedReplaceId) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        selectedReplaceId = sel.value;
      });
      row.appendChild(sel);
    } else {
      const single = document.createElement('strong');
      single.style.color = '#d5dbe5';
      single.textContent = `${existingList[0].title} · ${existingList[0].username || '（仅密码）'}`;
      row.appendChild(single);
    }
    slot.appendChild(row);
  }

  const runSave = async (replaceEntryId?: string, clickedBtn?: HTMLButtonElement | null) => {
    if (clickedBtn) {
      clickedBtn.disabled = true;
      clickedBtn.textContent = '保存中…';
    }
    try {
      await chrome.runtime.sendMessage({
        type: 'VAULT_SAVE_CAPTURE',
        url: params.url,
        title: params.title,
        username: params.username,
        password: params.password,
        ...(replaceEntryId ? { entryId: replaceEntryId } : {}),
      });
      cachedMatches = [];
      cachedMatchesUrl = '';
    } catch {
      // Ignore messaging error if page is navigating away
    }
    removeCaptureBanner();
  };

  card.querySelector('.close')?.addEventListener('click', removeCaptureBanner);
  card.querySelector('[data-act="dismiss"]')?.addEventListener('click', removeCaptureBanner);
  card.querySelector('[data-act="ignore"]')?.addEventListener('click', () => {
    void chrome.runtime.sendMessage({ type: 'VAULT_IGNORE_HOST', host: params.host }).catch(() => undefined);
    removeCaptureBanner();
  });
  card.querySelector<HTMLButtonElement>('[data-act="save-new"]')?.addEventListener('click', e => {
    void runSave(undefined, e.currentTarget as HTMLButtonElement);
  });
  card.querySelector<HTMLButtonElement>('[data-act="replace"]')?.addEventListener('click', e => {
    void runSave(selectedReplaceId || params.entryId, e.currentTarget as HTMLButtonElement);
  });

  shadow.appendChild(style);
  shadow.appendChild(card);
  document.documentElement.appendChild(hostEl);

  window.setTimeout(() => {
    if (document.getElementById(BANNER_HOST_ID) === hostEl) removeCaptureBanner();
  }, 24_000);
}

let lastCapturedSig = '';

async function inspectAndPromptCapture(container?: ParentNode | null): Promise<void> {
  hideDropdown();
  const pwInputs = findPasswordInputs(container ?? document);
  const pwInput = pwInputs.find(el => el.value.length > 0);
  if (!pwInput) return;

  const password = pwInput.value;
  const userInput = findUsernameInputNear(pwInput);
  const username = userInput?.value.trim() ?? '';
  const sig = `${window.location.origin}|${username}|${password.length}`;
  if (sig === lastCapturedSig) return;
  lastCapturedSig = sig;

  try {
    const res = (await chrome.runtime.sendMessage({
      type: 'VAULT_CHECK_CAPTURE',
      url: window.location.href,
      title: document.title,
      username,
      password,
    })) as CaptureCheckResponse | undefined;

    if (res?.ok && (res.action === 'create' || res.action === 'update' || res.action === 'choice') && res.host) {
      showCaptureBanner({
        action: res.action,
        url: window.location.href,
        title: res.title || document.title || res.host,
        host: res.host,
        username,
        password,
        entryId: res.entryId,
        isSameUser: res.isSameUser,
        existingEntries: res.existingEntries,
      });
    }
  } catch {
    // Extension context unavailable
  }
}

document.addEventListener(
  'submit',
  event => {
    const form = event.target instanceof HTMLFormElement ? event.target : null;
    void inspectAndPromptCapture(form);
  },
  true,
);

document.addEventListener(
  'click',
  event => {
    const target = event.target instanceof HTMLElement ? event.target.closest('button, input[type="submit"]') : null;
    if (!target) return;
    if (findPasswordInputs().some(el => el.value.length > 0)) {
      window.setTimeout(() => void inspectAndPromptCapture(document), 60);
    }
  },
  true,
);

chrome.runtime.onMessage.addListener((rawMessage, _sender, sendResponse) => {
  if (!rawMessage || typeof rawMessage !== 'object') return false;
  const msg = rawMessage as FillCredentialsMessage;
  if (msg.type === 'VAULT_FILL_CREDENTIALS') {
    const result = fillCredentials(msg.username, msg.password, null, msg.totpCode);
    hideDropdown();
    sendResponse(result);
    return false;
  }
  return false;
});

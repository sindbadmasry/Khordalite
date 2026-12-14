/* خردة لايت — مخازن + حسابات بدون أرباح وبدون فواتير
 * - الحركات: استلام / بيع / نقل بين المخازن، بالعبوات (عدد العبوات × قطع العبوة) وسعر القطعة اختياري.
 * - قيمة الحركة تُسجَّل في حساب الطرف (للمورد / على العميل).
 * - أجور النقل والتحميل في الحركة تُسجَّل مصروفات تلقائياً على حساب العامل.
 * - الحسابات: عملاء، موردين، ورش، عمال — كشف حساب عليه / له، سندات قبض وصرف، قيود يدوية، رواتب.
 */
const APP_VERSION = '2.7.0';
const PIN_KEY = 'khordalite_pin';
// نسخة عادية من سجل (بدون Proxy) ومقارنة ثابتة الترتيب
function plain(o) { return o == null ? null : JSON.parse(JSON.stringify(o)); }
function stableStr(o) {
  if (o === undefined) return 'null';
  if (o === null || typeof o !== 'object') return JSON.stringify(o);
  if (Array.isArray(o)) return '[' + o.map(stableStr).join(',') + ']';
  return '{' + Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + stableStr(o[k])).join(',') + '}';
}
// تاريخ داخل نص عربي: نعزله حتى لا تنقلب أجزاؤه
function ltrd(d) { return d ? '\u2066' + d + '\u2069' : ''; }
function fixDates(t) { return String(t || '').replace(/(^|[^\u2066\d])(\d{4}-\d{2}-\d{2})(?!\u2069)/g, (m, p, d) => p + ltrd(d)); }
const CASH = '__cash'; // عميل/مورد نقدي في الحركة
const LOCK_AFTER_MS = 60000; // يُقفل بعد دقيقة في الخلفية
const ACCOUNT_KINDS = ['عميل', 'مورد', 'ورشة', 'عامل'];
const PAY_TYPES = { 'يومي': 'يوم', 'أسبوعي': 'أسبوع', 'شهري': 'شهر', 'بالقطعة': 'قطعة' };
const EXPENSE_CATS = ['نقل', 'تحميل وتنزيل', 'تقفيل', 'رواتب', 'حوافز', 'كهرباء', 'إيجار', 'صيانة', 'متنوعة'];

function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function N(v) {
  const n = parseFloat(String(v ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/,/g, ''));
  return isFinite(n) ? n : 0;
}
function R(n) { return Math.round(n * 100) / 100; }
function parseFirebaseConfig(text) {
  text = String(text || '').trim();
  try { const j = JSON.parse(text); if (j.apiKey) return j; } catch (e) { /* صيغة جافاسكربت */ }
  const out = {};
  const re = /(\w+)\s*:\s*["'`]([^"'`]+)["'`]/g;
  let m;
  while ((m = re.exec(text))) out[m[1]] = m[2];
  return out.apiKey && out.projectId ? out : null;
}

function khordaLite() {
  return {
    store: null,
    mode: 'local',
    me: null,
    authReady: false,
    ready: false,
    online: navigator.onLine,
    data: { warehouses: [], cashboxes: [], items: [], accounts: [], moves: [], expenses: [], vouchers: [], entries: [], transfers: [], members: [], logs: [] },
    logsError: '',
    logFilter: { action: '', type: '', user: '', from: '', to: '', q: '' }, logLimit: 100, logOpen: '',
    meta: {},
    tab: 'home',
    busy: false,
    toast: { show: false, message: '', type: 'ok' },
    confirmBox: { show: false, text: '', action: null },
    modal: '',
    authView: 'login',

    // نماذج
    loginForm: { email: '', password: '' },
    setupForm: { company: '', name: '', email: '', password: '', password2: '' },
    cfgText: '',
    mf: null, ef: null, vf: null, enf: null, tf: null, atf: null, qf: null, af: null, itf: null, whf: null, cbf: null, uf: null, prf: null,
    pwf: { old: '', new1: '', new2: '' },

    // عرض
    moveView: null,
    ledger: null,          // { kind: 'account' | 'cashbox', id }
    lr: { from: '', to: '' }, // فترة الكشف (مشتركة بين كل الكشوف)
    stockWh: '',
    accFilter: { kind: '', q: '', bal: '' },
    moveFilter: { type: '', q: '', from: '', to: '', wh: '' },
    expFilter: { q: '', from: '', to: '', cat: '' },
    rep: { from: '', to: '' },
    inv: { wh: '', item: '', q: '', upto: '', hideZero: true },
    pick: null,            // اختيار عدة أصناف للحركة
    // رمز القفل: خاص بكل جهاز، محفوظ على الجهاز فقط (مشفّر)
    pinOn: false, locked: false, lockEntry: '', lockErr: '', lockFails: 0, lockUntil: 0, _hiddenAt: 0, pinf: null,

    init() {
      this.store = createStore();
      this.mode = this.store.mode;
      const d = new Date();
      this.rep.from = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-01';
      this.rep.to = todayStr();
      this.inv.upto = todayStr();
      window.addEventListener('online', () => (this.online = true));
      window.addEventListener('offline', () => (this.online = false));
      this.pinOn = !!localStorage.getItem(PIN_KEY);
      this.locked = this.pinOn;
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) this._hiddenAt = Date.now();
        else if (this.pinOn && this._hiddenAt && Date.now() - this._hiddenAt > LOCK_AFTER_MS) this.lockNow();
      });
      this.store.onAuth(m => this.onMember(m));
      if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !location.search.includes('emu')) {
        navigator.serviceWorker.register('sw.js').catch(() => {});
      }
    },
    onMember(m) {
      this.authReady = true;
      const same = this.me && m && this.me.uid === m.uid && this.me.role === m.role && this.ready;
      this.me = m;
      if (!m || m.missing || m.error || m.active === false) { this.ready = false; this.store.stop && this.store.stop(); return; }
      if (same) return;
      this.ready = false;
      this.store.subscribe(m.role === 'admin', (col, rows, allReady) => {
        if (col === 'meta') this.meta = rows || {};
        else if (col === 'logsError') { this.logsError = rows; return; }
        else if (col === 'logs') { this.logsError = ''; this.data.logs = rows.filter(l => l.type && Array.isArray(l.changes)); return; }
        else this.data[col] = rows;
        if (col === 'members' && this.me) {
          const mine = rows.find(x => x.uid === this.me.uid);
          if (mine && mine.active === false) { this.notify('تم إيقاف حسابك', 'error'); this.logout(); }
        }
        if (allReady) this.ready = true;
      }, e => this.notify('خطأ في الاتصال: ' + e.message, 'error'));
    },

    // ============ أدوات عامة ============
    notify(message, type = 'ok') {
      this.toast = { show: true, message, type };
      clearTimeout(this._t);
      this._t = setTimeout(() => (this.toast.show = false), 3000);
    },
    ask(text, action) { this.confirmBox = { show: true, text, action }; },
    doConfirm() { const a = this.confirmBox.action; this.confirmBox.show = false; if (a) a(); },
    fmt(n) { return R(N(n)).toLocaleString('en-US', { maximumFractionDigits: 2 }); },
    inRange(date, from, to) { return (!from || date >= from) && (!to || date <= to); },
    get isAdmin() { return this.me && this.me.role === 'admin'; },
    get loggedIn() { return this.me && !this.me.missing && !this.me.error && this.me.active !== false; },
    get companyName() { return this.meta.name || 'خردة لايت'; },
    get projectId() { return this.store && this.store.config ? this.store.config.projectId : ''; },
    errText(e) {
      const map = {
        'auth/invalid-credential': 'البريد أو كلمة المرور غير صحيحة', 'auth/wrong-password': 'البريد أو كلمة المرور غير صحيحة',
        'auth/user-not-found': 'البريد أو كلمة المرور غير صحيحة', 'auth/invalid-email': 'البريد الإلكتروني غير صحيح',
        'auth/email-already-in-use': 'البريد مستخدم بالفعل', 'auth/weak-password': 'كلمة المرور ضعيفة (6 أحرف على الأقل)',
        'auth/network-request-failed': 'لا يوجد اتصال بالإنترنت', 'auth/too-many-requests': 'محاولات كثيرة، حاول بعد قليل',
        'permission-denied': 'ليست لديك صلاحية لهذه العملية'
      };
      return map[e && e.code] || (e && e.message) || 'حدث خطأ';
    },
    async run(fn, okMsg) {
      if (this.busy) return;
      this.busy = true;
      try {
        const r = await fn();
        if (okMsg && r !== false) this.notify(okMsg);
        return r;
      } catch (e) {
        this.notify(this.errText(e), 'error');
        return false;
      } finally {
        this.busy = false;
      }
    },
    // كل حفظ يمر من هنا: يُنفَّذ ثم يُسجَّل في سجل العمليات مع الحالة قبل وبعد (للتراجع)
    async commit(ops, info) {
      let log = null;
      try { log = this.buildLog(ops, info); } catch (e) { console.warn(e); }
      const r = await this.store.commit(ops);
      if (log) this.store.log(log);
      return r;
    },
    buildLog(ops, info = {}) {
      if (!this.me || !this.me.uid) return null;
      // نفس السجل قد يُحذف ثم يُعاد في العملية نفسها: نحتفظ بحالته الأولى والأخيرة فقط
      const byKey = new Map();
      for (const o of ops) {
        if (o.op === 'meta' || !COLLECTIONS.includes(o.col)) continue;
        const id = o.op === 'set' ? o.rec.id : o.id, k = o.col + '|' + id;
        const after = o.op === 'set' ? plain(o.rec) : null;
        if (byKey.has(k)) { byKey.get(k).after = after; continue; }
        const cur = this.byId(o.col, id);
        byKey.set(k, { col: o.col, id, before: cur ? plain(cur) : null, after });
      }
      const changes = [...byKey.values()].filter(c => (c.before || c.after) && !(c.before && c.after && stableStr(c.before) === stableStr(c.after)));
      if (!changes.length) return null;
      const main = changes.find(c => !(c.col === 'expenses' && (c.after || c.before).moveId)) || changes[0];
      const rec = main.after || main.before;
      const action = info.action || (main.before && main.after ? 'edit' : main.after ? 'add' : 'delete');
      return {
        id: rid('L'), at: new Date().toISOString(), date: todayStr(),
        uid: this.me.uid, user: this.me.email || '', userName: this.me.name || '',
        action, col: main.col, type: info.type || this.logType(main.col, rec), label: info.label || this.logLabel(main.col, rec),
        count: changes.length, changes, undoOf: info.undoOf || '', undone: false
      };
    },
    logType(col, r) {
      if (col === 'moves') return this.moveLabel(r.type);
      if (col === 'expenses') return r.moveId ? 'أجور حركة' : r.category === 'رواتب' ? 'رواتب' : 'مصروف';
      if (col === 'vouchers') return r.quick ? 'معاملة سريعة' : 'سند ' + r.type;
      if (col === 'entries') return r.toAccountId ? 'تحويل بين حسابين' : 'تسوية';
      return { transfers: 'تحويل بين خزائن', accounts: 'حساب', items: 'صنف', warehouses: 'مخزن', cashboxes: 'خزنة' }[col] || col;
    },
    logLabel(col, r) {
      const amt = v => this.fmt(N(v));
      if (col === 'moves') return this.moveNo(r) + (this.moveParty(r) ? ' - ' + this.moveParty(r) : '') + ': ' + this.moveSummary(r) + (N(r.value) ? ' (' + amt(r.value) + ')' : '');
      if (col === 'expenses') return r.category + ': ' + r.description + (r.accountId ? ' - ' + this.accName(r.accountId) : '') + ' (' + amt(r.amount) + ')';
      if (col === 'vouchers' && r.quick) return (r.type === 'قبض' ? 'دخل الخزنة ' : 'خرج من الخزنة ') + amt(r.amount) + (r.notes ? ' - ' + r.notes : '');
      if (col === 'vouchers') return this.accName(r.accountId) + ' (' + amt(r.amount) + ')' + (r.notes ? ' - ' + r.notes : '');
      if (col === 'entries') return r.toAccountId ? this.accName(r.accountId) + ' ← ' + this.accName(r.toAccountId) + ' (' + amt(r.amount) + ')' : this.accName(r.accountId) + ': ' + r.side + ' ' + amt(r.amount) + ' - ' + r.notes;
      if (col === 'transfers') return this.cbName(r.from) + ' ← ' + this.cbName(r.to) + ' (' + amt(r.amount) + ')';
      if (col === 'accounts') return r.name + ' (' + r.kind + ')';
      return r.name || r.id;
    },
    // ============ سجل العمليات ============
    logActionText(a) { return { add: 'إضافة', edit: 'تعديل', delete: 'حذف', undo: 'تراجع' }[a] || a; },
    logActionClass(a) { return { add: 'c-in', edit: 'c-auto', delete: 'c-rose', undo: 'c-mut' }[a] || 'c-mut'; },
    get logTypes() { return [...new Set(this.data.logs.map(l => l.type))].sort(); },
    get logUsers() {
      const m = {};
      this.data.logs.forEach(l => { m[l.uid] = l.userName || l.user; });
      return Object.entries(m).map(([uid, name]) => ({ uid, name }));
    },
    get filteredLogs() {
      const f = this.logFilter, q = f.q.trim();
      return this.data.logs.filter(l => (!f.action || l.action === f.action) && (!f.type || l.type === f.type) && (!f.user || l.uid === f.user) &&
        this.inRange(l.date || (l.at || '').slice(0, 10), f.from, f.to) && (!q || (l.label || '').includes(q) || (l.type || '').includes(q)))
        .sort((a, b) => (b.at || '').localeCompare(a.at || ''));
    },
    logTime(l) { const d = new Date(l.at); return isNaN(d) ? '' : l.date + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); },
    // ما تغيّر في التعديل: أسماء الحقول بالعربي
    logDiff(c) {
      if (!c.before || !c.after) return [];
      const names = { date: 'التاريخ', amount: 'المبلغ', value: 'القيمة', accountId: 'الحساب', toAccountId: 'إلى حساب', cashboxId: 'الخزنة', warehouseId: 'المخزن', toWarehouseId: 'إلى مخزن',
        notes: 'ملاحظات', description: 'البيان', category: 'التصنيف', lines: 'الأصناف', workers: 'العمال', name: 'الاسم', kind: 'النوع', phone: 'الهاتف', opening: 'رصيد البداية',
        side: 'الجهة', type: 'النوع', perPack: 'قطع العبوة', inPrice: 'سعر الاستلام', outPrice: 'سعر البيع', active: 'نشط', vehicle: 'السيارة', from: 'من', to: 'إلى', cashName: 'الاسم', cash: 'نقدي', payType: 'نوع الأجر', rate: 'الأجر' };
      const show = (k, v) => {
        if (v == null || v === '') return '—';
        if (['accountId', 'toAccountId'].includes(k)) return this.accName(v);
        if (['cashboxId', 'from', 'to'].includes(k) && c.col !== 'moves') return this.cbName(v);
        if (['warehouseId', 'toWarehouseId'].includes(k)) return this.whName(v);
        if (k === 'lines') return v.map(l => this.itemName(l.itemId) + ' ' + this.fmt(l.packs)).join('، ');
        if (k === 'workers') return v.map(w => this.accName(w.accountId) + ' ' + this.fmt(w.amount)).join('، ');
        if (typeof v === 'number') return this.fmt(v);
        if (typeof v === 'boolean') return v ? 'نعم' : 'لا';
        return String(v);
      };
      const skip = ['createdAt', 'editedAt', 'editedBy', 'user', 'no', 'id'];
      const keys = [...new Set(Object.keys(c.before).concat(Object.keys(c.after)))].filter(k => !skip.includes(k));
      return keys.filter(k => stableStr(c.before[k]) !== stableStr(c.after[k]))
        .map(k => ({ k: names[k] || k, from: show(k, c.before[k]), to: show(k, c.after[k]) }));
    },
    logColName(col) { return { moves: 'حركة', expenses: 'مصروف', vouchers: 'سند', entries: 'قيد', transfers: 'تحويل', accounts: 'حساب', items: 'صنف', warehouses: 'مخزن', cashboxes: 'خزنة' }[col] || col; },
    undoLog(l) {
      if (!this.isAdmin) return;
      if (l.undone) return this.notify('تم التراجع عن هذه العملية من قبل', 'error');
      const later = l.changes.filter(c => {
        const cur = this.byId(c.col, c.id);
        return stableStr(cur ? plain(cur) : null) !== stableStr(c.after || null);
      });
      const what = { add: 'سيتم حذف ما أُضيف', edit: 'سترجع البيانات كما كانت قبل التعديل', delete: 'سيتم استرجاع ما حُذف', undo: 'سيتم إلغاء التراجع' }[l.action] || '';
      const warn = later.length ? '\n\nتنبيه: هذه البيانات تغيّرت بعد هذه العملية، والتراجع سيُرجعها لحالتها قبل العملية.' : '';
      this.ask('التراجع عن ' + this.logActionText(l.action) + ' ' + l.type + ': ' + l.label + '؟\n' + what + '.' + warn, () => this.run(async () => {
        const ops = l.changes.map(c => c.before ? { op: 'set', col: c.col, rec: c.before } : { op: 'del', col: c.col, id: c.id });
        await this.commit(ops, { action: 'undo', undoOf: l.id, type: l.type, label: 'تراجع عن ' + this.logActionText(l.action) + ': ' + l.label });
        await this.store.log({ ...plain(l), undone: true, undoneBy: this.me.email, undoneAt: new Date().toISOString() });
      }, 'تم التراجع'));
    },

    // ============ الدخول والإعداد ============
    login() {
      const f = this.loginForm;
      if (!f.email.trim() || !f.password) return this.notify('أدخل البريد وكلمة المرور', 'error');
      this.run(() => this.store.signIn(f.email.trim(), f.password)).then(() => { this.loginForm.password = ''; this.tab = 'home'; });
    },
    logout() { this.store.signOut(); this.tab = 'home'; },

    // ============ رمز القفل ============
    async pinHash(pin, salt) {
      const data = new TextEncoder().encode(salt + ':' + pin);
      const buf = await crypto.subtle.digest('SHA-256', data);
      return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
    },
    async pinCheck(pin) {
      let s; try { s = JSON.parse(localStorage.getItem(PIN_KEY) || 'null'); } catch (e) { s = null; }
      return !!s && s.hash === await this.pinHash(pin, s.salt);
    },
    async pinSave(pin) {
      const salt = [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(PIN_KEY, JSON.stringify({ salt, hash: await this.pinHash(pin, salt) }));
      this.pinOn = true;
    },
    pinClear() { localStorage.removeItem(PIN_KEY); this.pinOn = false; this.locked = false; },
    lockNow() { if (!this.pinOn) return; this.locked = true; this.lockEntry = ''; this.lockErr = ''; },
    async lockKey(k) {
      if (Date.now() < this.lockUntil) return;
      if (k === 'del') { this.lockEntry = this.lockEntry.slice(0, -1); return; }
      if (this.lockEntry.length >= 4) return;
      this.lockEntry += k; this.lockErr = '';
      if (this.lockEntry.length < 4) return;
      const ok = await this.pinCheck(this.lockEntry);
      this.lockEntry = '';
      if (ok) { this.locked = false; this.lockFails = 0; return; }
      this.lockFails++;
      if (this.lockFails >= 5) {
        this.lockUntil = Date.now() + 30000; this.lockFails = 0;
        this.lockErr = 'محاولات كثيرة خاطئة، انتظر 30 ثانية';
        setTimeout(() => { this.lockErr = ''; }, 30000);
      } else this.lockErr = 'الرمز غير صحيح';
    },
    forgotPin() {
      if (!confirm('سيتم تسجيل الخروج وإلغاء رمز القفل على هذا الجهاز، ثم ادخل بالبريد وكلمة المرور واضبط رمزاً جديداً. متابعة؟')) return;
      this.pinClear(); this.logout();
    },
    openPin(mode) { this.pinf = { mode, step: mode === 'set' ? 'new' : 'old', first: '', entry: '', err: '' }; this.modal = 'pin'; },
    get pinTitle() {
      const f = this.pinf || {};
      return f.step === 'old' ? 'أدخل الرمز الحالي' : f.step === 'new' ? 'أدخل الرمز الجديد (4 أرقام)' : 'أعد إدخال الرمز للتأكيد';
    },
    async pinfKey(k) {
      const f = this.pinf;
      if (k === 'del') { f.entry = f.entry.slice(0, -1); return; }
      if (f.entry.length >= 4) return;
      f.entry += k; f.err = '';
      if (f.entry.length < 4) return;
      const v = f.entry; f.entry = '';
      if (f.step === 'old') {
        if (!(await this.pinCheck(v))) { f.err = 'الرمز الحالي غير صحيح'; return; }
        if (f.mode === 'remove') { this.pinClear(); this.modal = ''; this.notify('تم إلغاء رمز القفل على هذا الجهاز'); return; }
        f.step = 'new'; return;
      }
      if (f.step === 'new') { f.first = v; f.step = 'confirm'; return; }
      if (v !== f.first) { f.err = 'الرمزان غير متطابقين، أعد المحاولة'; f.step = 'new'; f.first = ''; return; }
      await this.pinSave(v); this.modal = ''; this.notify('تم ضبط رمز القفل لهذا الجهاز');
    },
    pinKeyboard(e) {
      const fn = this.locked && this.loggedIn ? 'lockKey' : (this.modal === 'pin' && this.pinf ? 'pinfKey' : '');
      if (!fn) return;
      if (/^[0-9]$/.test(e.key)) { e.preventDefault(); this[fn](e.key); }
      else if (e.key === 'Backspace') { e.preventDefault(); this[fn]('del'); }
    },
    createCompany() {
      const f = this.setupForm;
      if (!f.company.trim()) return this.notify('أدخل اسم الشركة', 'error');
      if (!/^\S+@\S+\.\S+$/.test(f.email.trim())) return this.notify('أدخل بريد إلكتروني صحيح', 'error');
      if (f.password.length < 6) return this.notify('كلمة المرور 6 أحرف على الأقل', 'error');
      if (f.password !== f.password2) return this.notify('كلمتا المرور غير متطابقتين', 'error');
      this.run(async () => {
        try {
          await this.store.createCompany(f.company.trim(), f.email.trim(), f.password, f.name.trim());
          if (this.store.refreshMember) await this.store.refreshMember();
        } catch (e) {
          if (e.code === 'permission-denied') throw new Error('تعذّر الإنشاء: إما أن الشركة مُنشأة بالفعل (سجّل الدخول)، أو أن قواعد الأمان firestore.rules لم تُنشر بعد في Firestore ← Rules');
          throw e;
        }
      }, 'تم إنشاء الشركة');
    },
    saveFbConfig() {
      const cfg = parseFirebaseConfig(this.cfgText);
      if (!cfg) return this.notify('الصق إعدادات Firebase كما هي (firebaseConfig)', 'error');
      localStorage.setItem(FB_CONFIG_KEY, JSON.stringify(cfg));
      location.reload();
    },
    useLocalMode() {
      this.ask('الرجوع للوضع التجريبي على الجهاز؟ (لن تُحذف بيانات Firebase)', () => {
        localStorage.removeItem(FB_CONFIG_KEY);
        location.reload();
      });
    },

    // ============ أسماء ============
    byId(col, id) { return this.data[col].find(x => x.id === id); },
    itemName(id) { const i = this.byId('items', id); return i ? i.name : '—'; },
    item(id) { return this.byId('items', id) || {}; },
    accName(id) { const a = this.byId('accounts', id); return a ? a.name : ''; },
    whName(id) { const w = this.byId('warehouses', id); return w ? w.name : '—'; },
    cbName(id) { const c = this.byId('cashboxes', id); return c ? c.name : '—'; },
    moveNo(m) { return ({ in: 'س-', out: 'ب-', transfer: 'ن-' }[m.type] || '') + m.no; },
    moveLabel(type) { return { in: 'استلام', out: 'بيع', transfer: 'نقل' }[type]; },
    get multiWh() { return this.data.warehouses.length > 1; },
    get multiCb() { return this.data.cashboxes.length > 1; },
    get defaultWh() { return (this.data.warehouses[0] || {}).id || ''; },
    // الخزنة الافتراضية: المختارة من إعدادات الخزائن، وإلا أول خزنة
    get defaultCb() {
      const id = this.meta.defaultCashbox;
      if (id && this.data.cashboxes.some(c => c.id === id)) return id;
      return (this.data.cashboxes[0] || {}).id || '';
    },
    setDefaultCb(c) {
      if (c.id === this.defaultCb) return;
      this.run(() => this.commit([{ op: 'meta', patch: { defaultCashbox: c.id } }]), 'أصبحت "' + c.name + '" الخزنة الافتراضية');
    },
    accountsOf(...kinds) {
      return this.data.accounts.filter(a => a.active !== false && (!kinds.length || kinds.includes(a.kind)))
        .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    },
    get activeItems() { return this.data.items.filter(i => i.active !== false).sort((a, b) => a.name.localeCompare(b.name, 'ar')); },
    packLabel(itemId) { const i = this.item(itemId); return i.packName || 'عبوة'; },
    qtyText(itemId, qty) {
      const i = this.item(itemId);
      const per = N(i.perPack);
      let t = this.fmt(qty) + ' ' + (i.unit || 'قطعة');
      if (per > 1) {
        const packs = Math.floor(qty / per), rest = R(qty - packs * per);
        t += ' (' + this.fmt(packs) + ' ' + (i.packName || 'عبوة') + (rest ? ' + ' + this.fmt(rest) : '') + ')';
      }
      return t;
    },

    // ============ المخزون ============
    stockOf(itemId, whId, exceptMoveId, upto) {
      let q = 0;
      for (const m of this.data.moves) {
        if (m.id === exceptMoveId) continue;
        if (upto && m.date > upto) continue;
        for (const l of m.lines) {
          if (l.itemId !== itemId) continue;
          if (m.type === 'in' && m.warehouseId === whId) q += N(l.qty);
          if (m.type === 'out' && m.warehouseId === whId) q -= N(l.qty);
          if (m.type === 'transfer') { if (m.warehouseId === whId) q -= N(l.qty); if (m.toWarehouseId === whId) q += N(l.qty); }
        }
      }
      return R(q);
    },
    get stockTable() {
      const whs = this.stockWh ? this.data.warehouses.filter(w => w.id === this.stockWh) : this.data.warehouses;
      return this.data.items.map(i => {
        const per = whs.map(w => ({ wh: w.id, qty: this.stockOf(i.id, w.id) }));
        return { ...i, per, total: R(per.reduce((s, x) => s + x.qty, 0)) };
      }).filter(r => r.active !== false || r.total).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    },

    // ============ الحركات ============
    newMove(type) {
      if (!this.activeItems.length) { this.notify('أضف الأصناف أولاً', 'error'); this.tab = 'items'; return; }
      if (type === 'transfer' && !this.multiWh) { this.notify('أضف مخزناً ثانياً أولاً', 'error'); this.tab = 'warehouses'; return; }
      const wh = this.defaultWh;
      this.mf = {
        id: '', type, date: todayStr(), warehouseId: wh,
        toWarehouseId: type === 'transfer' ? ((this.data.warehouses.find(w => w.id !== wh) || {}).id || '') : '',
        accountId: '', cashName: '', cashboxId: this.defaultCb, vehicle: '', notes: '',
        lines: [this.emptyLine()],
        workers: type === 'in' ? [this.emptyWorker('نقل')] : []
      };
      this.modal = 'move';
    },
    emptyLine() { return { itemId: '', packs: '', perPack: '', price: '' }; },
    // ===== اختيار عدة أصناف مرة واحدة (استلام / بيع / نقل) =====
    openPicker() {
      const have = new Set(this.mf.lines.filter(l => l.itemId).map(l => l.itemId));
      this.pick = { q: '', rows: this.activeItems.filter(i => !have.has(i.id)).map(i => ({ itemId: i.id, packs: '' })) };
      if (!this.pick.rows.length) { this.pick = null; return this.notify('كل الأصناف مضافة بالفعل', 'error'); }
      this.modal = 'picker';
    },
    get pickRows() {
      const q = (this.pick && this.pick.q || '').trim();
      return this.pick ? this.pick.rows.filter(r => !q || this.itemName(r.itemId).includes(q)) : [];
    },
    get pickCount() { return this.pick ? this.pick.rows.filter(r => N(r.packs) > 0).length : 0; },
    applyPicker() {
      const chosen = this.pick.rows.filter(r => N(r.packs) > 0);
      if (!chosen.length) return this.notify('اكتب العدد أمام الأصناف المطلوبة', 'error');
      this.mf.lines = this.mf.lines.filter(l => l.itemId || N(l.packs));
      chosen.forEach(r => { const l = { ...this.emptyLine(), itemId: r.itemId }; this.onLineItem(l); l.packs = r.packs; this.mf.lines.push(l); });
      this.pick = null;
      this.modal = 'move';
      this.notify('تمت إضافة ' + chosen.length + ' صنف');
    },
    emptyWorker(task) { return { accountId: '', task: task || 'تحميل', mode: 'fixed', rate: '', amount: '', paid: false, cashboxId: this.defaultCb }; },
    onLineItem(l) {
      const i = this.item(l.itemId);
      l.perPack = N(i.perPack) || 1;
      const p = this.mf.type === 'out' ? i.outPrice : i.inPrice;
      l.price = this.mf.type === 'transfer' ? '' : (N(p) ? N(p) : '');
    },
    lineQty(l) { return R(N(l.packs) * (N(l.perPack) || 1)); },
    lineValue(l) { return R(this.lineQty(l) * N(l.price)); },
    moveValue(mf) { return R(mf.lines.reduce((s, l) => s + this.lineValue(l), 0)); },
    movePacks(mf) { return R(mf.lines.reduce((s, l) => s + N(l.packs), 0)); },
    workerAmount(mf, w) { return w.mode === 'pack' ? R(N(w.rate) * this.movePacks(mf)) : R(N(w.amount)); },
    workersTotal(mf) { return R((mf.workers || []).reduce((s, w) => s + this.workerAmount(mf, w), 0)); },
    savedWorkersTotal(m) { return R((m.workers || []).reduce((s, w) => s + N(w.amount), 0)); },
    editMove(m) {
      const c = JSON.parse(JSON.stringify(m));
      c.lines = c.lines.map(l => ({ itemId: l.itemId, packs: l.packs, perPack: l.perPack, price: l.price || '' }));
      c.workers = (c.workers || []).map(w => ({ ...this.emptyWorker(), ...w, rate: w.rate || '', amount: w.mode === 'pack' ? '' : w.amount }));
      if (c.cash) c.accountId = CASH;
      c.cashName = c.cashName || ''; c.cashboxId = c.cashboxId || this.defaultCb;
      this.mf = c;
      this.moveView = null;
      this.modal = 'move';
    },
    saveMove() {
      const mf = this.mf;
      const lines = mf.lines.filter(l => l.itemId || N(l.packs));
      if (!mf.warehouseId) return this.notify('اختر المخزن', 'error');
      if (mf.type === 'transfer' && (!mf.toWarehouseId || mf.toWarehouseId === mf.warehouseId)) return this.notify('اختر مخزنين مختلفين', 'error');
      if (!lines.length) return this.notify('أضف صنفاً واحداً على الأقل', 'error');
      for (const l of lines) {
        if (!l.itemId) return this.notify('اختر الصنف في كل سطر', 'error');
        if (this.lineQty(l) <= 0) return this.notify('أدخل العدد لـ ' + this.itemName(l.itemId), 'error');
      }
      const value = this.moveValue({ lines });
      const isCash = mf.type !== 'transfer' && mf.accountId === CASH;
      if (isCash && value <= 0) return this.notify('أدخل سعر القطعة: ' + this.cashLabel(mf.type) + ' يُسجّل بقيمته في الخزنة', 'error');
      if (isCash && !mf.cashboxId) return this.notify('اختر الخزنة', 'error');
      if (value > 0 && !mf.accountId && mf.type !== 'transfer') return this.notify('اختر ' + (mf.type === 'in' ? 'المورد / الورشة' : 'العميل') + ' لتسجيل القيمة في حسابه', 'error');
      // التحقق من الرصيد في كل مخزن متأثر
      const delta = {};
      const add = (it, wh, q) => { const k = it + '|' + wh; delta[k] = (delta[k] || 0) + q; };
      lines.forEach(l => {
        const q = this.lineQty(l);
        if (mf.type === 'in') add(l.itemId, mf.warehouseId, q);
        if (mf.type === 'out') add(l.itemId, mf.warehouseId, -q);
        if (mf.type === 'transfer') { add(l.itemId, mf.warehouseId, -q); add(l.itemId, mf.toWarehouseId, q); }
      });
      const old = mf.id ? this.byId('moves', mf.id) : null;
      if (old) old.lines.forEach(l => { add(l.itemId, old.warehouseId, 0); if (old.toWarehouseId) add(l.itemId, old.toWarehouseId, 0); });
      for (const k in delta) {
        const [it, wh] = k.split('|');
        const base = this.stockOf(it, wh, mf.id);
        const after = base + delta[k];
        if (after < -1e-9 && after < this.stockOf(it, wh) - 1e-9) {
          return this.notify('الرصيد غير كافٍ: ' + this.itemName(it) + ' في ' + this.whName(wh) + ' (المتاح ' + this.fmt(Math.max(base, 0)) + ')', 'error');
        }
      }
      const workers = (mf.workers || []).filter(w => w.accountId || N(w.amount) || N(w.rate));
      for (const w of workers) {
        if (!w.accountId) return this.notify('اختر العامل في كل سطر من الأجور', 'error');
        if (this.workerAmount(mf, w) <= 0) return this.notify('أدخل أجر ' + this.accName(w.accountId), 'error');
        if (w.paid && !w.cashboxId) return this.notify('اختر الخزنة المدفوع منها', 'error');
      }
      const sameType = this.data.moves.filter(m => m.type === mf.type);
      const rec = {
        id: mf.id || rid('M'),
        no: mf.no || (sameType.reduce((mx, m) => Math.max(mx, N(m.no)), 0) + 1),
        type: mf.type, date: mf.date || todayStr(),
        warehouseId: mf.warehouseId, toWarehouseId: mf.type === 'transfer' ? mf.toWarehouseId : '',
        accountId: mf.type === 'transfer' || isCash ? '' : (mf.accountId || ''),
        cash: isCash, cashName: isCash ? (mf.cashName || '').trim() : '', cashboxId: isCash ? mf.cashboxId : '',
        vehicle: (mf.vehicle || '').trim(), notes: (mf.notes || '').trim(),
        lines: lines.map(l => ({ itemId: l.itemId, packs: R(N(l.packs)), perPack: N(l.perPack) || 1, qty: this.lineQty(l), price: mf.type === 'transfer' ? 0 : R(N(l.price)), value: mf.type === 'transfer' ? 0 : this.lineValue(l) })),
        value: mf.type === 'transfer' ? 0 : value,
        workers: workers.map(w => ({ accountId: w.accountId, task: (w.task || '').trim(), mode: w.mode, rate: w.mode === 'pack' ? N(w.rate) : 0, amount: this.workerAmount(mf, w), paid: !!w.paid, cashboxId: w.paid ? w.cashboxId : '' })),
        user: mf.user || this.me.email,
        createdAt: mf.createdAt || new Date().toISOString(),
        editedBy: mf.id ? this.me.email : '', editedAt: mf.id ? new Date().toISOString() : ''
      };
      const ops = [{ op: 'set', col: 'moves', rec }];
      this.data.expenses.filter(e => e.moveId === rec.id).forEach(e => ops.push({ op: 'del', col: 'expenses', id: e.id }));
      const label = this.moveLabel(rec.type) + ' ' + this.moveNo(rec);
      const items = rec.lines.map(l => this.itemName(l.itemId)).join('، ');
      rec.workers.forEach((w, i) => {
        ops.push({ op: 'set', col: 'expenses', rec: {
          id: rec.id + '-W' + i, date: rec.date, category: w.task === 'نقل' ? 'نقل' : 'تحميل وتنزيل',
          description: (w.task || 'أجر') + ' - ' + label + ' (' + items + ')' + (w.mode === 'pack' ? ' ' + this.fmt(w.rate) + ' × ' + this.fmt(this.movePacks(rec)) : ''),
          amount: w.amount, accountId: w.accountId, cashboxId: w.cashboxId || '', moveId: rec.id, auto: true,
          warehouseId: rec.warehouseId, user: rec.user, createdAt: rec.createdAt
        } });
      });
      this.run(() => this.commit(ops)).then(r => {
        if (r === false) return;
        this.modal = '';
        const wt = this.savedWorkersTotal(rec);
        this.notify('تم حفظ ' + label + (rec.value ? ' بقيمة ' + this.fmt(rec.value) : '') + (wt ? ' ومصروف عمال ' + this.fmt(wt) : ''));
      });
    },
    deleteMove(m) {
      this.ask('حذف ' + this.moveLabel(m.type) + ' ' + this.moveNo(m) + ' ومصروفاتها؟', () => {
        const touched = [];
        m.lines.forEach(l => { touched.push([l.itemId, m.warehouseId]); if (m.toWarehouseId) touched.push([l.itemId, m.toWarehouseId]); });
        for (const [it, wh] of touched) {
          if (this.stockOf(it, wh, m.id) < -1e-9) return this.notify('لا يمكن الحذف: رصيد ' + this.itemName(it) + ' في ' + this.whName(wh) + ' سيصبح بالسالب', 'error');
        }
        const ops = [{ op: 'del', col: 'moves', id: m.id }];
        this.data.expenses.filter(e => e.moveId === m.id).forEach(e => ops.push({ op: 'del', col: 'expenses', id: e.id }));
        this.run(() => this.commit(ops), 'تم الحذف').then(() => (this.moveView = null));
      });
    },
    sortDesc(list) { return list.slice().sort((a, b) => (b.date + (b.createdAt || '')).localeCompare(a.date + (a.createdAt || ''))); },
    get filteredMoves() {
      const f = this.moveFilter, q = f.q.trim();
      return this.sortDesc(this.data.moves.filter(m => (!f.type || m.type === f.type) && this.inRange(m.date, f.from, f.to) &&
        (!f.wh || m.warehouseId === f.wh || m.toWarehouseId === f.wh) &&
        (!q || this.moveNo(m).includes(q) || (m.notes || '').includes(q) || (m.vehicle || '').includes(q) || this.moveParty(m).includes(q) ||
          m.lines.some(l => this.itemName(l.itemId).includes(q)) || (m.workers || []).some(w => this.accName(w.accountId).includes(q)))));
    },
    cashLabel(type) { return type === 'in' ? 'مورد نقدي' : 'عميل نقدي'; },
    // اسم الطرف في الحركة: حساب محدد أو نقدي
    moveParty(m) { return m.cash ? this.cashLabel(m.type) + (m.cashName ? ' - ' + m.cashName : '') : (m.accountId ? this.accName(m.accountId) : ''); },
    moveSummary(m) { return m.lines.map(l => this.itemName(l.itemId) + ' ' + this.fmt(l.packs) + ' ' + this.packLabel(l.itemId) + (N(l.perPack) > 1 ? ' × ' + this.fmt(l.perPack) : '')).join(' · '); },

    // ============ المصروفات ============
    newExpense(accountId, category) {
      this.ef = { id: '', date: todayStr(), category: category || '', description: '', amount: '', accountId: accountId || '', pay: accountId ? 'account' : 'cash', cashboxId: this.defaultCb, warehouseId: '' };
      this.modal = 'expense';
    },
    editExpense(e) {
      if (e.auto) { const m = this.byId('moves', e.moveId); if (m) return this.editMove(m); }
      this.ef = { ...e, pay: e.cashboxId ? 'cash' : 'account', cashboxId: e.cashboxId || this.defaultCb };
      this.modal = 'expense';
    },
    saveExpense() {
      const f = this.ef;
      if (!f.category.trim() && !f.description.trim()) return this.notify('أدخل التصنيف أو البيان', 'error');
      if (N(f.amount) <= 0) return this.notify('أدخل المبلغ', 'error');
      if (f.pay === 'account' && !f.accountId) return this.notify('اختر الحساب أو اجعله مدفوعاً من الخزنة', 'error');
      if (f.pay === 'cash' && !f.cashboxId) return this.notify('اختر الخزنة', 'error');
      const rec = {
        id: f.id || rid('E'), date: f.date || todayStr(), category: f.category.trim() || 'متنوعة',
        description: f.description.trim() || f.category.trim(), amount: R(N(f.amount)),
        accountId: f.accountId || '', cashboxId: f.pay === 'cash' ? f.cashboxId : '', moveId: '', auto: false,
        warehouseId: f.warehouseId || '', user: f.user || this.me.email, createdAt: f.createdAt || new Date().toISOString()
      };
      this.run(() => this.commit([{ op: 'set', col: 'expenses', rec }]), 'تم حفظ المصروف').then(r => { if (r !== false) this.modal = ''; });
    },
    deleteExpense(e) {
      if (e.auto) return this.notify('مصروف تلقائي: عدّل أو احذف الحركة المرتبطة به', 'error');
      this.ask('حذف المصروف "' + e.description + '"؟', () => this.run(() => this.commit([{ op: 'del', col: 'expenses', id: e.id }]), 'تم الحذف'));
    },
    get categories() {
      const s = new Set(EXPENSE_CATS);
      this.data.expenses.forEach(e => e.category && s.add(e.category));
      return [...s];
    },
    get filteredExpenses() {
      const f = this.expFilter, q = f.q.trim();
      return this.sortDesc(this.data.expenses.filter(e => this.inRange(e.date, f.from, f.to) && (!f.cat || e.category === f.cat) &&
        (!q || (e.description || '').includes(q) || (e.category || '').includes(q) || this.accName(e.accountId).includes(q))));
    },
    sum(list, key = 'amount') { return R(list.reduce((s, x) => s + N(x[key]), 0)); },

    // ============ السندات والقيود والتحويلات ============
    newVoucher(type, accountId, note) {
      this.vf = { id: '', type, date: todayStr(), accountId: accountId || '', cashboxId: this.defaultCb, amount: '', notes: note || '' };
      if (accountId && type === 'صرف') { const b = this.accountBalance(accountId); if (b < 0 && !note) this.vf.amount = -b; }
      if (accountId && type === 'قبض') { const b = this.accountBalance(accountId); if (b > 0) this.vf.amount = b; }
      this.modal = 'voucher';
    },
    editVoucher(v) { if (v.quick) return this.editQuick(v); this.vf = { ...v }; this.modal = 'voucher'; },
    // ============ معاملة سريعة: المبلغ فقط، تؤثر على الخزنة وحدها ============
    newQuick(dir) { this.qf = { id: '', date: todayStr(), dir: dir || 'in', amount: '', cashboxId: this.defaultCb, notes: '' }; this.modal = 'quick'; this.$nextTick(() => { const i = document.getElementById('quickAmount'); i && i.focus(); }); },
    editQuick(v) { this.qf = { ...v, dir: v.type === 'قبض' ? 'in' : 'out' }; this.modal = 'quick'; },
    saveQuick() {
      const f = this.qf;
      if (N(f.amount) <= 0) return this.notify('أدخل المبلغ', 'error');
      if (!f.cashboxId) return this.notify('اختر الخزنة', 'error');
      const rec = { id: f.id || rid('V'), quick: true, type: f.dir === 'in' ? 'قبض' : 'صرف', date: f.date || todayStr(), accountId: '', cashboxId: f.cashboxId, amount: R(N(f.amount)), notes: (f.notes || '').trim(), user: f.user || this.me.email, createdAt: f.createdAt || new Date().toISOString() };
      this.run(() => this.commit([{ op: 'set', col: 'vouchers', rec }]), f.dir === 'in' ? 'تم تسجيل ' + this.fmt(rec.amount) + ' داخل الخزنة' : 'تم تسجيل ' + this.fmt(rec.amount) + ' خارج من الخزنة').then(r => { if (r !== false) this.modal = ''; });
    },
    saveVoucher() {
      const f = this.vf;
      if (!f.accountId) return this.notify('اختر الحساب', 'error');
      if (!f.cashboxId) return this.notify('اختر الخزنة', 'error');
      if (N(f.amount) <= 0) return this.notify('أدخل المبلغ', 'error');
      const rec = { id: f.id || rid('V'), type: f.type, date: f.date || todayStr(), accountId: f.accountId, cashboxId: f.cashboxId, amount: R(N(f.amount)), notes: (f.notes || '').trim(), user: f.user || this.me.email, createdAt: f.createdAt || new Date().toISOString() };
      this.run(() => this.commit([{ op: 'set', col: 'vouchers', rec }]), 'تم حفظ سند ال' + rec.type).then(r => { if (r !== false) this.modal = ''; });
    },
    newEntry(accountId, side, note) {
      this.enf = { id: '', date: todayStr(), accountId: accountId || '', side: side || 'عليه', amount: '', notes: note || '' };
      this.modal = 'entry';
    },
    editEntry(e) { this.enf = { ...e }; this.modal = 'entry'; },
    saveEntry() {
      const f = this.enf;
      if (!f.accountId) return this.notify('اختر الحساب', 'error');
      if (N(f.amount) <= 0) return this.notify('أدخل المبلغ', 'error');
      if (!(f.notes || '').trim()) return this.notify('اكتب البيان', 'error');
      const rec = { id: f.id || rid('Q'), date: f.date || todayStr(), accountId: f.accountId, side: f.side, amount: R(N(f.amount)), notes: f.notes.trim(), user: f.user || this.me.email, createdAt: f.createdAt || new Date().toISOString() };
      this.run(() => this.commit([{ op: 'set', col: 'entries', rec }]), 'تم حفظ التسوية').then(r => { if (r !== false) this.modal = ''; });
    },
    // ============ تحويل مالي بين حسابين ============
    // مثال: العميل يدفع للمورد مباشرة عنا ← المحوِّل له، والمحوَّل إليه عليه
    newAccTransfer(fromId) {
      if (this.data.accounts.length < 2) return this.notify('أضف حسابين على الأقل', 'error');
      this.atf = { id: '', date: todayStr(), accountId: fromId || '', toAccountId: '', amount: '', notes: '' };
      this.modal = 'atransfer';
    },
    editAccTransfer(e) { this.atf = { ...e }; this.modal = 'atransfer'; },
    saveAccTransfer() {
      const f = this.atf;
      if (!f.accountId || !f.toAccountId) return this.notify('اختر الحسابين', 'error');
      if (f.accountId === f.toAccountId) return this.notify('اختر حسابين مختلفين', 'error');
      if (N(f.amount) <= 0) return this.notify('أدخل المبلغ', 'error');
      const rec = { id: f.id || rid('Q'), kind: 'تحويل', date: f.date || todayStr(), accountId: f.accountId, toAccountId: f.toAccountId, side: 'له', amount: R(N(f.amount)), notes: (f.notes || '').trim(), user: f.user || this.me.email, createdAt: f.createdAt || new Date().toISOString() };
      this.run(() => this.commit([{ op: 'set', col: 'entries', rec }]), 'تم حفظ التحويل').then(r => { if (r !== false) this.modal = ''; });
    },
    newTransfer() {
      if (!this.multiCb) return this.notify('أضف خزنة ثانية أولاً', 'error');
      this.tf = { id: '', date: todayStr(), from: this.defaultCb, to: (this.data.cashboxes.find(c => c.id !== this.defaultCb) || {}).id, amount: '', notes: '' };
      this.modal = 'transfer';
    },
    saveTransfer() {
      const f = this.tf;
      if (!f.from || !f.to || f.from === f.to) return this.notify('اختر خزنتين مختلفتين', 'error');
      if (N(f.amount) <= 0) return this.notify('أدخل المبلغ', 'error');
      const rec = { id: f.id || rid('T'), date: f.date || todayStr(), from: f.from, to: f.to, amount: R(N(f.amount)), notes: (f.notes || '').trim(), user: this.me.email, createdAt: new Date().toISOString() };
      this.run(() => this.commit([{ op: 'set', col: 'transfers', rec }]), 'تم التحويل').then(r => { if (r !== false) this.modal = ''; });
    },
    deleteRecord(col, rec, text) {
      this.ask('حذف ' + text + '؟', () => this.run(() => this.commit([{ op: 'del', col, id: rec.id }]), 'تم الحذف'));
    },

    // ============ الحسابات ============
    // الرصيد = عليه − له  (موجب: مستحق لنا ، سالب: مستحق علينا)
    accountRows(id) {
      const acc = this.byId('accounts', id) || {};
      const rows = [];
      const op = N(acc.opening);
      if (op) rows.push({ date: '', desc: 'رصيد سابق', a: op > 0 ? op : 0, b: op < 0 ? -op : 0 });
      this.data.moves.filter(m => m.accountId === id && N(m.value)).forEach(m => rows.push({
        date: m.date, desc: this.moveLabel(m.type) + ' ' + this.moveNo(m) + ': ' + this.moveSummary(m),
        a: m.type === 'out' ? N(m.value) : 0, b: m.type === 'in' ? N(m.value) : 0, ref: { kind: 'move', rec: m }
      }));
      this.data.expenses.filter(e => e.accountId === id).forEach(e => rows.push({
        date: e.date, desc: e.category + ': ' + e.description + (e.cashboxId ? ' (مدفوع نقداً)' : ''),
        a: e.cashboxId ? N(e.amount) : 0, b: N(e.amount), ref: { kind: 'expense', rec: e }
      }));
      this.data.vouchers.filter(v => v.accountId === id).forEach(v => rows.push({
        date: v.date, desc: 'سند ' + v.type + (v.notes ? ' - ' + v.notes : '') + (this.multiCb ? ' (' + this.cbName(v.cashboxId) + ')' : ''),
        a: v.type === 'صرف' ? N(v.amount) : 0, b: v.type === 'قبض' ? N(v.amount) : 0, ref: { kind: 'voucher', rec: v }
      }));
      this.data.entries.forEach(e => {
        const note = e.notes ? ' (' + e.notes + ')' : '';
        if (e.toAccountId) {
          if (e.accountId === id) rows.push({ date: e.date, desc: 'تحويل إلى ' + this.accName(e.toAccountId) + note, a: 0, b: N(e.amount), ref: { kind: 'atransfer', rec: e } });
          if (e.toAccountId === id) rows.push({ date: e.date, desc: 'تحويل من ' + this.accName(e.accountId) + note, a: N(e.amount), b: 0, ref: { kind: 'atransfer', rec: e } });
        } else if (e.accountId === id) rows.push({
          date: e.date, desc: 'تسوية: ' + e.notes, a: e.side === 'عليه' ? N(e.amount) : 0, b: e.side === 'له' ? N(e.amount) : 0, ref: { kind: 'entry', rec: e }
        });
      });
      rows.sort((x, y) => (x.date || '').localeCompare(y.date || ''));
      let bal = 0;
      rows.forEach(r => { bal = R(bal + r.a - r.b); r.balance = bal; });
      return rows;
    },
    accountBalance(id) { const r = this.accountRows(id); return r.length ? r[r.length - 1].balance : 0; },
    balText(b) { return Math.abs(b) < 0.005 ? 'لا يوجد رصيد' : (b > 0 ? 'عليه ' : 'له ') + this.fmt(Math.abs(b)); },
    balClass(b) { return Math.abs(b) < 0.005 ? 'muted' : b > 0 ? 'green' : 'rose'; },
    get accountList() {
      const f = this.accFilter, q = f.q.trim();
      return this.data.accounts.map(a => ({ ...a, balance: this.accountBalance(a.id) }))
        .filter(a => (!f.kind || a.kind === f.kind) && (!q || a.name.includes(q) || (a.phone || '').includes(q)) &&
          (!f.bal || (f.bal === 'debt' ? a.balance > 0.005 : a.balance < -0.005)))
        .sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance) || a.name.localeCompare(b.name, 'ar'));
    },
    get totals() {
      let rec = 0, pay = 0;
      this.data.accounts.forEach(a => { const b = this.accountBalance(a.id); if (b > 0) rec += b; else pay -= b; });
      return { receivable: R(rec), payable: R(pay) };
    },
    newAccount(kind) {
      this.af = { id: '', name: '', kind: kind || 'مورد', phone: '', openingAmount: '', openingSide: 'عليه', payType: 'يومي', rate: '', active: true, notes: '' };
      this.modal = 'account';
    },
    editAccount(a) {
      const op = N(a.opening);
      this.af = { ...a, openingAmount: op ? Math.abs(op) : '', openingSide: op < 0 ? 'له' : 'عليه', payType: a.payType || 'يومي', rate: a.rate || '' };
      this.modal = 'account';
    },
    quickAccount(target, kind) {
      this._quick = target;
      this.newAccount(kind);
    },
    saveAccount() {
      const f = this.af;
      const name = f.name.trim();
      if (!name) return this.notify('أدخل الاسم', 'error');
      if (this.data.accounts.some(a => a.name === name && a.id !== f.id)) return this.notify('الاسم موجود بالفعل', 'error');
      const amt = R(N(f.openingAmount));
      const rec = {
        id: f.id || rid('A'), name, kind: f.kind, phone: (f.phone || '').trim(), notes: (f.notes || '').trim(),
        opening: f.openingSide === 'له' ? -amt : amt, active: f.active !== false,
        payType: f.kind === 'عامل' ? f.payType : '', rate: f.kind === 'عامل' ? R(N(f.rate)) : 0,
        createdAt: f.createdAt || new Date().toISOString()
      };
      this.run(() => this.commit([{ op: 'set', col: 'accounts', rec }]), 'تم الحفظ').then(r => {
        if (r === false) return;
        const q = this._quick;
        this._quick = null;
        if (q) {
          this.modal = q.modal;
          if (q.modal === 'move') { if (q.index === -1) this.mf.accountId = rec.id; else this.mf.workers[q.index].accountId = rec.id; }
          if (q.modal === 'expense') this.ef.accountId = rec.id;
          if (q.modal === 'voucher') this.vf.accountId = rec.id;
        } else this.modal = '';
      });
    },
    closeAccountModal() { const q = this._quick; this._quick = null; this.modal = q ? q.modal : ''; },
    deleteAccount(a) {
      const used = this.data.moves.some(m => m.accountId === a.id || (m.workers || []).some(w => w.accountId === a.id)) ||
        ['expenses', 'vouchers', 'entries'].some(c => this.data[c].some(x => x.accountId === a.id || x.toAccountId === a.id));
      if (used) return this.notify('للحساب حركات، يمكنك إيقافه بدلاً من الحذف', 'error');
      this.deleteRecord('accounts', a, a.name);
    },
    openLedger(kind, id) { this.ledger = { kind, id }; },
    // فلتر الكشف: ما قبل "من" يُجمع في سطر رصيد سابق، وما بعد "إلى" لا يظهر
    get ledgerRows() {
      if (!this.ledger) return [];
      const L = { ...this.ledger, ...this.lr };
      const all = L.kind === 'account' ? this.accountRows(L.id) : this.cashboxRows(L.id);
      if (!L.from && !L.to) return all;
      const before = L.from ? all.filter(r => !r.date || r.date < L.from) : all.filter(r => !r.date);
      const inside = all.filter(r => r.date && (!L.from || r.date >= L.from) && (!L.to || r.date <= L.to));
      const rows = [];
      if (before.length) {
        const bal = before[before.length - 1].balance;
        if (Math.abs(bal) >= 0.005) rows.push({ date: '', desc: L.from ? 'رصيد سابق قبل ' + ltrd(L.from) : 'رصيد سابق', a: bal > 0 ? bal : 0, b: bal < 0 ? -bal : 0, balance: bal });
      }
      return rows.concat(inside);
    },
    get ledgerFinal() { const r = this.ledgerRows; return r.length ? r[r.length - 1].balance : 0; },
    get ledgerRangeText() {
      const L = this.lr;
      if (L.from && L.to) return 'من ' + ltrd(L.from) + ' إلى ' + ltrd(L.to);
      if (L.from) return 'من ' + ltrd(L.from) + ' حتى ' + ltrd(todayStr());
      return 'حتى ' + ltrd(L.to || todayStr());
    },
    ledgerPreset(p) {
      const L = this.lr, d = new Date(), t = todayStr();
      const ym = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      if (p === 'month') { L.from = ym + '-01'; L.to = t; }
      if (p === 'year') { L.from = d.getFullYear() + '-01-01'; L.to = t; }
      if (p === 'all') { L.from = ''; L.to = ''; }
    },
    ledgerEdit(r) {
      if (!r.ref || !this.isAdmin) return;
      const { kind, rec } = r.ref;
      this.ledger = null;
      if (kind === 'move') this.moveView = rec;
      if (kind === 'expense') this.editExpense(rec);
      if (kind === 'voucher') this.editVoucher(rec);
      if (kind === 'entry') this.editEntry(rec);
      if (kind === 'atransfer') this.editAccTransfer(rec);
      if (kind === 'transfer') this.deleteRecord('transfers', rec, 'التحويل');
    },

    // ============ الخزائن ============
    cashboxRows(id) {
      const cb = this.byId('cashboxes', id) || {};
      const rows = [];
      if (N(cb.opening)) rows.push({ date: '', desc: 'رصيد سابق', a: Math.max(N(cb.opening), 0), b: Math.max(-N(cb.opening), 0) });
      this.data.vouchers.filter(v => v.cashboxId === id).forEach(v => rows.push({ date: v.date, desc: v.quick ? 'معاملة سريعة' + (v.notes ? ' - ' + v.notes : '') : 'سند ' + v.type + ' - ' + this.accName(v.accountId) + (v.notes ? ' (' + v.notes + ')' : ''), a: v.type === 'قبض' ? N(v.amount) : 0, b: v.type === 'صرف' ? N(v.amount) : 0, ref: { kind: 'voucher', rec: v } }));
      this.data.expenses.filter(e => e.cashboxId === id).forEach(e => rows.push({ date: e.date, desc: 'مصروف ' + e.category + ': ' + e.description + (e.accountId ? ' — ' + this.accName(e.accountId) : ''), a: 0, b: N(e.amount), ref: { kind: 'expense', rec: e } }));
      this.data.moves.filter(m => m.cash && m.cashboxId === id && N(m.value)).forEach(m => rows.push({
        date: m.date, desc: this.moveLabel(m.type) + ' نقدي ' + this.moveNo(m) + (m.cashName ? ' - ' + m.cashName : '') + ': ' + this.moveSummary(m),
        a: m.type === 'out' ? N(m.value) : 0, b: m.type === 'in' ? N(m.value) : 0, ref: { kind: 'move', rec: m } }));
      this.data.transfers.forEach(t => {
        if (t.from === id) rows.push({ date: t.date, desc: 'تحويل إلى ' + this.cbName(t.to), a: 0, b: N(t.amount), ref: { kind: 'transfer', rec: t } });
        if (t.to === id) rows.push({ date: t.date, desc: 'تحويل من ' + this.cbName(t.from), a: N(t.amount), b: 0, ref: { kind: 'transfer', rec: t } });
      });
      rows.sort((x, y) => (x.date || '').localeCompare(y.date || ''));
      let bal = 0;
      rows.forEach(r => { bal = R(bal + r.a - r.b); r.balance = bal; });
      return rows;
    },
    cashboxBalance(id) { const r = this.cashboxRows(id); return r.length ? r[r.length - 1].balance : 0; },
    get cashTotal() { return R(this.data.cashboxes.reduce((s, c) => s + this.cashboxBalance(c.id), 0)); },

    // ============ الرواتب ============
    openPayroll() {
      const workers = this.accountsOf('عامل');
      if (!workers.length) return this.notify('أضف العمال أولاً (حساب نوعه عامل)', 'error');
      const d = new Date();
      this.prf = {
        date: todayStr(), period: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'), payNow: false, cashboxId: this.defaultCb,
        rows: workers.map(w => ({ accountId: w.id, payType: w.payType || 'يومي', rate: w.rate || '', units: w.payType === 'شهري' || w.payType === 'أسبوعي' ? 1 : '', on: true }))
      };
      this.tab = 'payroll';
    },
    payrollGross(r) { return R(N(r.units) * N(r.rate)); },
    get payrollTotal() { return this.prf ? R(this.prf.rows.filter(r => r.on).reduce((s, r) => s + this.payrollGross(r), 0)) : 0; },
    savePayroll() {
      const f = this.prf;
      if (!f.period.trim()) return this.notify('اكتب الفترة', 'error');
      const rows = f.rows.filter(r => r.on && this.payrollGross(r) > 0);
      if (!rows.length) return this.notify('لا توجد رواتب بقيمة', 'error');
      if (f.payNow && !f.cashboxId) return this.notify('اختر الخزنة', 'error');
      const ops = rows.map(r => ({ op: 'set', col: 'expenses', rec: {
        id: rid('E'), date: f.date, category: 'رواتب',
        description: 'راتب ' + f.period + ' (' + this.fmt(r.units) + ' ' + PAY_TYPES[r.payType] + ' × ' + this.fmt(r.rate) + ')',
        amount: this.payrollGross(r), accountId: r.accountId, cashboxId: f.payNow ? f.cashboxId : '', moveId: '', auto: false,
        user: this.me.email, createdAt: new Date().toISOString()
      } }));
      this.run(() => this.commit(ops, { type: 'رواتب', label: 'رواتب ' + rows.length + ' عامل بإجمالي ' + this.fmt(this.payrollTotal) }), 'تم تسجيل رواتب ' + rows.length + ' عامل بإجمالي ' + this.fmt(this.payrollTotal)).then(r => { if (r !== false) { this.prf = null; this.tab = 'accounts'; } });
    },

    // ============ الأصناف والمخازن والخزائن ============
    newItem() { this.itf = { id: '', name: '', unit: 'قطعة', packName: 'كرتونة', perPack: '', inPrice: '', outPrice: '', active: true }; this.modal = 'item'; },
    editItem(i) { this.itf = { ...i }; this.modal = 'item'; },
    saveItem() {
      const f = this.itf, name = f.name.trim();
      if (!name) return this.notify('أدخل اسم الصنف', 'error');
      if (this.data.items.some(i => i.name === name && i.id !== f.id)) return this.notify('يوجد صنف بنفس الاسم', 'error');
      const rec = { id: f.id || rid('I'), name, unit: (f.unit || '').trim() || 'قطعة', packName: (f.packName || '').trim(), perPack: N(f.perPack) || 1, inPrice: R(N(f.inPrice)), outPrice: R(N(f.outPrice)), active: f.active !== false };
      this.run(() => this.commit([{ op: 'set', col: 'items', rec }]), 'تم حفظ الصنف').then(r => { if (r !== false) this.modal = ''; });
    },
    deleteItem(i) {
      if (this.data.moves.some(m => m.lines.some(l => l.itemId === i.id))) return this.notify('للصنف حركات، يمكنك إيقافه بدلاً من الحذف', 'error');
      this.deleteRecord('items', i, 'الصنف ' + i.name);
    },
    newWh() { this.whf = { id: '', name: '', location: '' }; this.modal = 'wh'; },
    editWh(w) { this.whf = { ...w }; this.modal = 'wh'; },
    saveWh() {
      const f = this.whf;
      if (!f.name.trim()) return this.notify('أدخل اسم المخزن', 'error');
      const rec = { id: f.id || rid('WH'), name: f.name.trim(), location: (f.location || '').trim() };
      this.run(() => this.commit([{ op: 'set', col: 'warehouses', rec }]), 'تم الحفظ').then(r => { if (r !== false) this.modal = ''; });
    },
    deleteWh(w) {
      if (this.data.warehouses.length < 2) return this.notify('يجب وجود مخزن واحد على الأقل', 'error');
      if (this.data.moves.some(m => m.warehouseId === w.id || m.toWarehouseId === w.id)) return this.notify('للمخزن حركات، لا يمكن حذفه', 'error');
      this.deleteRecord('warehouses', w, w.name);
    },
    newCb() { this.cbf = { id: '', name: '', openingAmount: '', openingSide: 'عليه', isDefault: false }; this.modal = 'cb'; },
    editCb(c) { const o = N(c.opening); this.cbf = { ...c, openingAmount: o ? Math.abs(o) : '', openingSide: o < 0 ? 'له' : 'عليه', isDefault: c.id === this.defaultCb }; this.modal = 'cb'; },
    saveCb() {
      const f = this.cbf;
      if (!f.name.trim()) return this.notify('أدخل اسم الخزنة', 'error');
      const amt = R(Math.abs(N(f.openingAmount)));
      const rec = { id: f.id || rid('CB'), name: f.name.trim(), opening: f.openingSide === 'له' ? -amt : amt };
      const ops = [{ op: 'set', col: 'cashboxes', rec }];
      if (f.isDefault && rec.id !== this.defaultCb) ops.push({ op: 'meta', patch: { defaultCashbox: rec.id } });
      this.run(() => this.commit(ops), 'تم الحفظ').then(r => { if (r !== false) this.modal = ''; });
    },
    deleteCb(c) {
      if (this.data.cashboxes.length < 2) return this.notify('يجب وجود خزنة واحدة على الأقل', 'error');
      if (this.cashboxRows(c.id).some(r => r.ref)) return this.notify('للخزنة حركات، لا يمكن حذفها', 'error');
      this.deleteRecord('cashboxes', c, c.name);
    },

    // ============ المستخدمين ============
    newUser() { this.uf = { uid: '', name: '', email: '', password: '', role: 'user', active: true }; this.modal = 'user'; },
    editUser(u) { this.uf = { ...u, password: '' }; this.modal = 'user'; },
    saveUser() {
      const f = this.uf;
      if (!f.uid) {
        if (!/^\S+@\S+\.\S+$/.test(f.email.trim())) return this.notify('أدخل بريد إلكتروني صحيح', 'error');
        if (f.password.length < 6) return this.notify('كلمة المرور 6 أحرف على الأقل', 'error');
        return this.run(() => this.store.addMember(f.email.trim(), f.password, f.role, f.name.trim()), 'تم إنشاء حساب ' + f.email).then(r => { if (r !== false) this.modal = ''; });
      }
      if (f.uid === this.me.uid && (f.role !== 'admin' || !f.active)) return this.notify('لا يمكنك إيقاف حسابك أو تغيير صلاحيته', 'error');
      this.run(() => this.store.updateMember(f.uid, { name: f.name.trim(), role: f.role, active: !!f.active }), 'تم الحفظ').then(r => { if (r !== false) this.modal = ''; });
    },
    changePassword() {
      const f = this.pwf;
      if (f.new1.length < 6) return this.notify('كلمة المرور 6 أحرف على الأقل', 'error');
      if (f.new1 !== f.new2) return this.notify('كلمتا المرور غير متطابقتين', 'error');
      this.run(() => this.store.changePassword(f.old, f.new1), 'تم تغيير كلمة المرور').then(r => { if (r !== false) { this.modal = ''; this.pwf = { old: '', new1: '', new2: '' }; } });
    },
    saveCompanyName() {
      const name = (this.meta.name || '').trim();
      if (!name) return;
      this.run(() => this.commit([{ op: 'meta', patch: { name } }]), 'تم الحفظ');
    },

    // ============ التقارير ============
    get report() {
      const { from, to } = this.rep;
      const moves = this.data.moves.filter(m => this.inRange(m.date, from, to));
      const exps = this.data.expenses.filter(e => this.inRange(e.date, from, to));
      const vchAll = this.data.vouchers.filter(v => this.inRange(v.date, from, to));
      const vch = vchAll.filter(v => !v.quick);
      const quick = this.sortDesc(vchAll.filter(v => v.quick));
      const items = this.data.items.map(i => {
        const r = { name: i.name, unit: i.unit, in: 0, out: 0, tr: 0, inPacks: 0, outPacks: 0, inValue: 0, outValue: 0 };
        moves.forEach(m => m.lines.forEach(l => {
          if (l.itemId !== i.id) return;
          if (m.type === 'in') { r.in += N(l.qty); r.inPacks += N(l.packs); r.inValue += N(l.value); }
          if (m.type === 'out') { r.out += N(l.qty); r.outPacks += N(l.packs); r.outValue += N(l.value); }
          if (m.type === 'transfer') r.tr += N(l.qty);
        }));
        return r;
      }).filter(r => r.in || r.out || r.tr);
      const byAcc = {};
      moves.filter(m => m.type === 'in' && (m.accountId || m.cash)).forEach(m => {
        const k = m.cash ? CASH : m.accountId;
        byAcc[k] = byAcc[k] || { name: m.cash ? this.cashLabel('in') : this.accName(k), count: 0, packs: 0, value: 0 };
        byAcc[k].count++; byAcc[k].packs += m.lines.reduce((s, l) => s + N(l.packs), 0); byAcc[k].value += N(m.value);
      });
      const byCat = {};
      exps.forEach(e => { byCat[e.category] = R((byCat[e.category] || 0) + N(e.amount)); });
      const byWorker = {};
      exps.filter(e => e.accountId).forEach(e => { byWorker[e.accountId] = R((byWorker[e.accountId] || 0) + N(e.amount)); });
      return {
        counts: { in: moves.filter(m => m.type === 'in').length, out: moves.filter(m => m.type === 'out').length, transfer: moves.filter(m => m.type === 'transfer').length },
        inValue: this.sum(moves.filter(m => m.type === 'in'), 'value'), outValue: this.sum(moves.filter(m => m.type === 'out'), 'value'),
        items, receipts: Object.values(byAcc).sort((a, b) => b.value - a.value),
        byCat: Object.entries(byCat).map(([k, v]) => ({ k, v })).sort((a, b) => b.v - a.v),
        byWorker: Object.entries(byWorker).map(([k, v]) => ({ name: this.accName(k), kind: (this.byId('accounts', k) || {}).kind, v })).sort((a, b) => b.v - a.v),
        quick, quickIn: this.sum(quick.filter(v => v.type === 'قبض')), quickOut: this.sum(quick.filter(v => v.type === 'صرف')),
        expTotal: this.sum(exps), received: this.sum(vch.filter(v => v.type === 'قبض')), paid: this.sum(vch.filter(v => v.type === 'صرف')),
        cashExp: this.sum(exps.filter(e => e.cashboxId))
      };
    },
    get todayStats() {
      const t = todayStr();
      const mv = this.data.moves.filter(m => m.date === t);
      return { in: mv.filter(m => m.type === 'in').length, out: mv.filter(m => m.type === 'out').length, exp: this.sum(this.data.expenses.filter(e => e.date === t)) };
    },

    // ============ الجرد ============
    get invTable() {
      const f = this.inv, q = f.q.trim();
      const whs = f.wh ? this.data.warehouses.filter(w => w.id === f.wh) : this.data.warehouses;
      return this.data.items
        .filter(i => (!f.item || i.id === f.item) && (!q || i.name.includes(q)))
        .map(i => {
          const per = whs.map(w => ({ wh: w.id, qty: this.stockOf(i.id, w.id, null, f.upto) }));
          const total = R(per.reduce((s, x) => s + x.qty, 0));
          const pp = N(i.perPack);
          return { ...i, per, total, packs: pp > 1 ? Math.floor(total / pp) : '', rest: pp > 1 ? R(total - Math.floor(total / pp) * pp) : '' };
        })
        .filter(r => !f.hideZero || Math.abs(r.total) > 1e-9)
        .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    },
    get invWhs() { return this.inv.wh ? this.data.warehouses.filter(w => w.id === this.inv.wh) : this.data.warehouses; },
    invPackText(r) { return r.packs === '' ? '—' : this.fmt(r.packs) + ' ' + (r.packName || 'عبوة') + (r.rest ? ' + ' + this.fmt(r.rest) : ''); },

    // ============ الطباعة ============
    esc(t) { return String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); },
    // doc: { title, subtitle, info: [[label, value]], cards: [{label, value, color}], sections: [{title, cols: [{t, num}], rows: [[cell]], foot: [cell]}], notes, signatures }
    // cell: نص أو { v, c: 'g'|'r'|'b'|'a', bold }
    printDoc(mode, doc) {
      // التواريخ تُعرض من اليسار لليمين داخل النص العربي
      const e = v => this.esc(v).replace(/(\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?)/g, '<bdi dir="ltr">$1</bdi>');
      const cell = (c, col, tag) => {
        const o = c && typeof c === 'object' ? c : { v: c };
        const cls = [col && col.num ? 'n' : '', o.c || '', o.bold ? 'bd' : ''].join(' ');
        return '<' + tag + ' class="' + cls + '">' + e(o.v) + '</' + tag + '>';
      };
      const now = new Date();
      const html = '<div class="pd">' +
        '<div class="pd-head"><img src="icon-192.png" alt=""><div><div class="pd-co">' + e(this.companyName) + '</div><div class="pd-title">' + e(doc.title) + '</div>' +
        (doc.subtitle ? '<div class="pd-sub">' + e(doc.subtitle) + '</div>' : '') + '</div></div>' +
        (doc.info && doc.info.length ? '<div class="pd-info">' + doc.info.filter(x => x[1] !== '' && x[1] != null).map(x => '<span><b>' + e(x[0]) + ':</b> ' + e(x[1]) + '</span>').join('') + '</div>' : '') +
        (doc.cards && doc.cards.length ? '<div class="pd-cards">' + doc.cards.map(c => '<div class="pd-card ' + (c.color || '') + '"><div class="v">' + e(c.value) + '</div><div class="l">' + e(c.label) + '</div></div>').join('') + '</div>' : '') +
        (doc.sections || []).filter(sec => sec.rows && sec.rows.length).map(sec =>
          (sec.title ? '<h3>' + e(sec.title) + '</h3>' : '') +
          '<table><thead><tr>' + sec.cols.map(c => '<th class="' + (c.num ? 'n' : '') + '">' + e(c.t) + '</th>').join('') + '</tr></thead><tbody>' +
          sec.rows.map(r => '<tr>' + r.map((c, i) => cell(c, sec.cols[i], 'td')).join('') + '</tr>').join('') + '</tbody>' +
          (sec.foot ? '<tfoot><tr>' + sec.foot.map((c, i) => cell(c, sec.cols[i], 'td')).join('') + '</tr></tfoot>' : '') + '</table>').join('') +
        (doc.notes ? '<p class="pd-notes">' + e(doc.notes) + '</p>' : '') +
        (doc.signatures ? '<div class="pd-sign">' + doc.signatures.map(x => '<div>' + e(x) + '<span></span></div>').join('') + '</div>' : '') +
        '<div class="pd-foot">صدر بتاريخ ' + e(todayStr() + ' ' + String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0')) + ' · بواسطة ' + e(this.me.name || this.me.email) + '</div></div>';
      if (mode === 'pdf') return this.makePdf(html, doc.title);
      let area = document.getElementById('printArea');
      if (!area) { area = document.createElement('div'); area.id = 'printArea'; document.body.appendChild(area); }
      area.innerHTML = html;
      document.body.classList.add('printing');
      const done = () => { document.body.classList.remove('printing'); area.innerHTML = ''; window.removeEventListener('afterprint', done); };
      window.addEventListener('afterprint', done);
      const imgs = [...area.querySelectorAll('img')];
      Promise.all(imgs.map(i => i.complete ? 1 : new Promise(r => { i.onload = i.onerror = r; }))).then(() => setTimeout(() => window.print(), 50));
    },
    // الخزنة تمثل أحد المديرين: الوارد عليه والمنصرف له، والرصيد عليه (معه مال) أو له (دفع من ماله)
    cbText(b) { return this.balText(b); },
    cbCell(b) { return this.balCell(b); },
    balCell(b) { return { v: this.balText(b), c: Math.abs(b) < 0.005 ? '' : b > 0 ? 'g' : 'r', bold: true }; },
    printLedger(mode) {
      const L = this.ledger, rows = this.ledgerRows, isAcc = L.kind === 'account';
      const final = this.ledgerFinal;
      const acc = isAcc ? this.byId('accounts', L.id) || {} : {};
      return this.printDoc(mode, {
        title: isAcc ? 'كشف حساب: ' + acc.name : 'كشف خزنة: ' + this.cbName(L.id),
        subtitle: this.ledgerRangeText,
        info: isAcc ? [['النوع', acc.kind], ['الهاتف', acc.phone]] : [],
        cards: [
          { label: isAcc ? 'إجمالي عليه' : 'إجمالي الوارد', value: this.fmt(this.sum(rows, 'a')), color: 'g' },
          { label: isAcc ? 'إجمالي له' : 'إجمالي المنصرف', value: this.fmt(this.sum(rows, 'b')), color: 'r' },
          { label: isAcc ? 'الرصيد' : 'رصيد الخزنة', value: isAcc ? this.balText(final) : this.cbText(final), color: 'a' }
        ],
        sections: [{
          cols: [{ t: 'التاريخ' }, { t: 'البيان' }, { t: isAcc ? 'عليه' : 'وارد', num: true }, { t: isAcc ? 'له' : 'منصرف', num: true }, { t: 'الرصيد', num: true }],
          rows: rows.map(r => [r.date || 'سابق', fixDates(r.desc), { v: r.a ? this.fmt(r.a) : '', c: 'g' }, { v: r.b ? this.fmt(r.b) : '', c: 'r' }, isAcc ? this.balCell(r.balance) : this.cbCell(r.balance)]),
          foot: ['', { v: 'الإجمالي', bold: true }, { v: this.fmt(this.sum(rows, 'a')), c: 'g', bold: true }, { v: this.fmt(this.sum(rows, 'b')), c: 'r', bold: true }, isAcc ? this.balCell(final) : this.cbCell(final)]
        }]
      });
    },
    printMove(m, mode) {
      const hasValue = N(m.value) > 0;
      return this.printDoc(mode, {
        title: 'سند ' + this.moveLabel(m.type) + ' رقم ' + this.moveNo(m),
        info: [['التاريخ', m.date], [m.type === 'in' ? 'المورد / الورشة' : 'العميل', this.moveParty(m)], ['الخزنة', m.cash ? this.cbName(m.cashboxId) : ''],
          [m.type === 'in' ? 'إلى مخزن' : 'من مخزن', this.multiWh || m.toWarehouseId ? this.whName(m.warehouseId) : ''], ['إلى مخزن', m.toWarehouseId ? this.whName(m.toWarehouseId) : ''],
          ['السيارة / السائق', m.vehicle], ['المستخدم', m.user]],
        cards: hasValue ? [{ label: 'إجمالي القيمة', value: this.fmt(m.value), color: m.type === 'in' ? 'r' : 'g' }, { label: 'عدد العبوات', value: this.fmt(m.lines.reduce((s, l) => s + N(l.packs), 0)), color: 'b' }] : [],
        sections: [{
          title: 'الأصناف',
          cols: [{ t: 'الصنف' }, { t: 'العبوات', num: true }, { t: 'قطع العبوة', num: true }, { t: 'الكمية', num: true }].concat(hasValue ? [{ t: 'سعر القطعة', num: true }, { t: 'القيمة', num: true }] : []),
          rows: m.lines.map(l => [this.itemName(l.itemId), this.fmt(l.packs) + ' ' + this.packLabel(l.itemId), this.fmt(l.perPack), this.fmt(l.qty) + ' ' + (this.item(l.itemId).unit || '')].concat(hasValue ? [this.fmt(l.price), { v: this.fmt(l.value), bold: true }] : [])),
          foot: hasValue ? [{ v: 'الإجمالي', bold: true }, '', '', '', '', { v: this.fmt(m.value), bold: true, c: 'a' }] : null
        }, {
          title: 'أجور النقل والعمال',
          cols: [{ t: 'العامل' }, { t: 'العمل' }, { t: 'الدفع' }, { t: 'المبلغ', num: true }],
          rows: (m.workers || []).map(w => [this.accName(w.accountId), w.task + (w.mode === 'pack' ? ' – ' + this.fmt(w.rate) + ' للعبوة' : ''), w.paid ? 'مدفوع' : 'على الحساب', { v: this.fmt(w.amount), c: 'r' }])
        }],
        notes: m.notes ? 'ملاحظات: ' + m.notes : '',
        signatures: m.type === 'transfer' ? ['توقيع المُرسِل', 'توقيع المُستلِم'] : ['توقيع المستلم', 'توقيع المسلِّم']
      });
    },
    printInventory(mode) {
      const whs = this.invWhs, multi = whs.length > 1, rows = this.invTable;
      return this.printDoc(mode, {
        title: 'جرد المخزون',
        subtitle: 'حتى ' + this.inv.upto,
        info: [['المخزن', this.inv.wh ? this.whName(this.inv.wh) : 'كل المخازن'], ['الصنف', this.inv.item ? this.itemName(this.inv.item) : 'كل الأصناف']],
        cards: [{ label: 'عدد الأصناف', value: rows.length, color: 'b' }, { label: 'إجمالي الكمية', value: this.fmt(this.sum(rows, 'total')), color: 'g' }],
        sections: [{
          cols: [{ t: 'الصنف' }].concat(multi ? whs.map(w => ({ t: w.name, num: true })) : []).concat([{ t: 'الكمية', num: true }, { t: 'العبوات', num: true }, { t: 'الجرد الفعلي', num: true }]),
          rows: rows.map(r => [{ v: r.name, bold: true }].concat(multi ? r.per.map(p => this.fmt(p.qty)) : []).concat([{ v: this.fmt(r.total) + ' ' + r.unit, bold: true, c: r.total < 0 ? 'r' : '' }, this.invPackText(r), '']))
        }],
        signatures: ['أمين المخزن', 'المراجع']
      });
    },
    printReport(mode) {
      const r = this.report;
      return this.printDoc(mode, {
        title: 'تقرير الفترة', subtitle: 'من ' + (this.rep.from || 'البداية') + ' إلى ' + (this.rep.to || todayStr()),
        cards: [
          { label: 'حركات استلام', value: r.counts.in, color: 'g' }, { label: 'حركات بيع', value: r.counts.out, color: 'b' },
          { label: 'قيمة الاستلام', value: this.fmt(r.inValue), color: 'a' }, { label: 'قيمة المبيعات', value: this.fmt(r.outValue), color: 'g' },
          { label: 'المصروفات', value: this.fmt(r.expTotal), color: 'r' }, { label: 'مقبوضات / مدفوعات', value: this.fmt(r.received) + ' / ' + this.fmt(r.paid + r.cashExp), color: 'b' },
          ...(r.quick.length ? [{ label: 'معاملات سريعة: داخل / خارج', value: this.fmt(r.quickIn) + ' / ' + this.fmt(r.quickOut), color: 'a' }] : [])
        ],
        sections: [
          { title: 'حركة الأصناف', cols: [{ t: 'الصنف' }, { t: 'استلام', num: true }, { t: 'بيع', num: true }, { t: 'نقل', num: true }],
            rows: r.items.map(x => [x.name, { v: this.fmt(x.in) + (x.inPacks ? ' قطعة – ' + this.fmt(x.inPacks) + ' عبوة' : ''), c: 'g' }, { v: this.fmt(x.out) + (x.outPacks ? ' قطعة – ' + this.fmt(x.outPacks) + ' عبوة' : ''), c: 'b' }, this.fmt(x.tr)]) },
          { title: 'الاستلام حسب المورد / الورشة', cols: [{ t: 'الحساب' }, { t: 'مرات', num: true }, { t: 'عبوات', num: true }, { t: 'القيمة', num: true }],
            rows: r.receipts.map(x => [x.name, x.count, this.fmt(x.packs), { v: this.fmt(x.value), bold: true }]) },
          { title: 'المصروفات حسب التصنيف', cols: [{ t: 'التصنيف' }, { t: 'المبلغ', num: true }],
            rows: r.byCat.map(x => [x.k, { v: this.fmt(x.v), c: 'r' }]), foot: [{ v: 'الإجمالي', bold: true }, { v: this.fmt(r.expTotal), c: 'r', bold: true }] },
          { title: 'المصروفات على الحسابات', cols: [{ t: 'الحساب' }, { t: 'النوع' }, { t: 'المبلغ', num: true }],
            rows: r.byWorker.map(x => [x.name, x.kind, { v: this.fmt(x.v), c: 'r' }]) },
          ...(r.quick.length ? [{ title: 'المعاملات السريعة', cols: [{ t: 'التاريخ' }, { t: 'ملاحظة' }, { t: 'داخل', num: true }, { t: 'خارج', num: true }],
            rows: r.quick.map(v => [v.date, v.notes || '', { v: v.type === 'قبض' ? this.fmt(v.amount) : '', c: 'g' }, { v: v.type === 'صرف' ? this.fmt(v.amount) : '', c: 'r' }]),
            foot: ['', { v: 'الإجمالي', bold: true }, { v: this.fmt(r.quickIn), c: 'g', bold: true }, { v: this.fmt(r.quickOut), c: 'r', bold: true }] }] : [])
        ]
      });
    },
    printAccounts(mode) {
      const list = this.accountList;
      return this.printDoc(mode, {
        title: 'أرصدة الحسابات' + (this.accFilter.kind ? ' — ' + this.accFilter.kind : ''), subtitle: 'حتى ' + todayStr(),
        cards: [{ label: 'مستحقات لنا', value: this.fmt(this.totals.receivable), color: 'g' }, { label: 'مستحقات علينا', value: this.fmt(this.totals.payable), color: 'r' }],
        sections: [{ cols: [{ t: 'الاسم' }, { t: 'النوع' }, { t: 'الهاتف' }, { t: 'عليه', num: true }, { t: 'له', num: true }],
          rows: list.map(a => [{ v: a.name, bold: true }, a.kind, a.phone || '', { v: a.balance > 0.005 ? this.fmt(a.balance) : '', c: 'g' }, { v: a.balance < -0.005 ? this.fmt(-a.balance) : '', c: 'r' }]),
          foot: [{ v: 'الإجمالي', bold: true }, '', '', { v: this.fmt(list.reduce((s, a) => s + (a.balance > 0 ? a.balance : 0), 0)), c: 'g', bold: true }, { v: this.fmt(list.reduce((s, a) => s + (a.balance < 0 ? -a.balance : 0), 0)), c: 'r', bold: true }] }]
      });
    },
    printExpenses(mode) {
      const list = this.filteredExpenses, f = this.expFilter;
      return this.printDoc(mode, {
        title: 'المصروفات' + (f.cat ? ' — ' + f.cat : ''), subtitle: (f.from || f.to) ? 'من ' + (f.from || 'البداية') + ' إلى ' + (f.to || todayStr()) : 'كل الفترات',
        cards: [{ label: 'عدد المصروفات', value: list.length, color: 'b' }, { label: 'الإجمالي', value: this.fmt(this.sum(list)), color: 'r' }],
        sections: [{ cols: [{ t: 'التاريخ' }, { t: 'التصنيف' }, { t: 'البيان' }, { t: 'الحساب' }, { t: 'الدفع' }, { t: 'المبلغ', num: true }],
          rows: list.map(e => [e.date, e.category, e.description, this.accName(e.accountId), e.cashboxId ? 'مدفوع' : 'على الحساب', { v: this.fmt(e.amount), c: 'r' }]),
          foot: [{ v: 'الإجمالي', bold: true }, '', '', '', '', { v: this.fmt(this.sum(list)), c: 'r', bold: true }] }]
      });
    },

    // ============ ملف PDF للمشاركة (واتساب وغيره) ============
    pdfReady: null,
    loadScript(src) {
      return new Promise((ok, fail) => {
        if (document.querySelector('script[src="' + src + '"]')) return ok();
        const sc = document.createElement('script');
        sc.src = src; sc.onload = ok; sc.onerror = () => fail(new Error('تعذّر تحميل أداة PDF'));
        document.head.appendChild(sc);
      });
    },
    async makePdf(html, title) {
      if (this.busy) return;
      this.busy = true;
      const box = document.createElement('div');
      box.className = 'pdf-render';
      box.innerHTML = html;
      document.body.appendChild(box);
      try {
        await this.loadScript('vendor/html2pdf/html2pdf.bundle.min.js');
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
        await Promise.all([...box.querySelectorAll('img')].map(i => i.complete ? 1 : new Promise(r => { i.onload = i.onerror = r; })));
        let blob;
        try {
          blob = await this.nativePdf(box.firstElementChild);
        } catch (err) {
          console.warn('native pdf failed, fallback', err);
          blob = await this.canvasPdf(box);
        }
        const name = String(title || 'تقرير').replace(/[\\/:*?"<>|]+/g, '-').trim() + ' ' + todayStr() + '.pdf';
        const file = new File([blob], name, { type: 'application/pdf' });
        if (this.pdfReady && this.pdfReady.url) URL.revokeObjectURL(this.pdfReady.url);
        this.pdfReady = { file, name, title, url: URL.createObjectURL(blob), canShare: !!(navigator.canShare && navigator.canShare({ files: [file] })) };
        this.modal = this.modal || '';
        this._pdfBack = this.modal;
        this.modal = 'pdf';
      } catch (e) {
        this.notify('تعذّر إنشاء ملف PDF: ' + (e.message || e), 'error');
      } finally {
        box.remove();
        this.busy = false;
      }
    },
    // تحويل ملف إلى data URL لتضمينه داخل الصورة
    async toDataUrl(url) {
      const blob = await (await fetch(url)).blob();
      return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
    },
    async pdfCss() {
      if (this._pdfCss) return this._pdfCss;
      // خط Cairo مضمّن + قواعد تنسيق التقرير
      let fonts = '';
      for (const w of [400, 600, 700, 900]) {
        for (const [sub, range] of [['arabic', 'U+0600-06FF,U+0750-077F,U+200C-200E,U+FB50-FDFF,U+FE70-FEFC'], ['latin', 'U+0000-00FF,U+2000-206F,U+20AC,U+2212']]) {
          const data = await this.toDataUrl('vendor/cairo/cairo-' + sub + '-' + w + '-normal.woff2');
          fonts += "@font-face{font-family:'Cairo';font-weight:" + w + ";src:url(" + data + ") format('woff2');unicode-range:" + range + ';}';
        }
      }
      this._pdfCss = fonts;
      return this._pdfCss;
    },
    async newJsPdf() {
      const tmp = document.createElement('div');
      return html2pdf().set({ jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }, html2canvas: { scale: 1 } }).from(tmp).toPdf().get('pdf');
    },
    // يرسم التقرير بمحرك المتصفح نفسه (نص عربي سليم) ثم يقسّمه على صفحات A4
    async nativePdf(el) {
      const W = el.offsetWidth, H = el.scrollHeight, S = Math.max(1, Math.min(2, 32000 / H));
      const top0 = el.getBoundingClientRect().top;
      const rects = [...el.querySelectorAll('tr, h3, .pd-card, .pd-sign, .pd-head, .pd-info, .pd-foot, .pd-total')]
        .map(x => { const r = x.getBoundingClientRect(); return { t: r.top - top0, b: r.bottom - top0 }; });
      const M = { t: 10, x: 8, b: 10 };
      const pageW = 210 - 2 * M.x, pageH = 297 - M.t - M.b;
      const pagePx = Math.floor(W * pageH / pageW);
      // رؤوس الجداول تتكرر أعلى كل صفحة جديدة يبدأ فيها الجدول من المنتصف
      const heads = [...el.querySelectorAll('table')].map(t => {
        const r = t.getBoundingClientRect(), th = t.tHead && t.tHead.getBoundingClientRect();
        return th ? { t: r.top - top0, b: r.bottom - top0, ht: th.top - top0, hh: th.height } : null;
      }).filter(Boolean);
      const headAt = y => heads.find(h => y > h.ht + h.hh + 1 && y < h.b - 1);
      const cuts = [0], pageHead = [null];
      while (H - cuts[cuts.length - 1] > pagePx - (pageHead[pageHead.length - 1] ? pageHead[pageHead.length - 1].hh : 0)) {
        const start = cuts[cuts.length - 1], ph = pageHead[pageHead.length - 1];
        let cut = start + pagePx - (ph ? ph.hh : 0), moved = true;
        while (moved) {
          moved = false;
          for (const r of rects) if (r.t < cut - 1 && r.b > cut + 1 && r.t > start + 40) { cut = r.t; moved = true; }
        }
        cut = Math.floor(cut);
        cuts.push(cut); pageHead.push(headAt(cut) || null);
      }
      cuts.push(H);
      const clone = el.cloneNode(true);
      // ننسخ التنسيق المحسوب لكل عنصر داخله مباشرة، لأن بعض المتصفحات تتجاهل ملف التنسيق داخل الصورة
      const PROPS = ['display', 'box-sizing', 'width', 'min-width', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
        'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'border-top', 'border-right', 'border-bottom', 'border-left',
        'border-top-left-radius', 'border-top-right-radius', 'border-bottom-left-radius', 'border-bottom-right-radius',
        'background-color', 'background-image', 'color', 'font-family', 'font-size', 'font-weight', 'line-height', 'text-align',
        'direction', 'white-space', 'vertical-align', 'flex-grow', 'flex-shrink', 'flex-basis', 'flex-direction', 'flex-wrap',
        'row-gap', 'column-gap', 'align-items', 'justify-content', 'opacity', 'overflow', 'border-collapse', 'height'];
      const src = [el, ...el.querySelectorAll('*')], dst = [clone, ...clone.querySelectorAll('*')];
      src.forEach((o, i) => {
        const cs = getComputedStyle(o);
        dst[i].setAttribute('style', PROPS
          .map(k => k + ':' + cs.getPropertyValue(k)).join(';'));
        dst[i].removeAttribute('class');
      });
      clone.style.width = W + 'px';
      for (const img of clone.querySelectorAll('img')) img.setAttribute('src', await this.toDataUrl(img.getAttribute('src')));
      const css = (await this.pdfCss()).replace(/&/g, '&amp;').replace(/</g, '&lt;');
      const body = new XMLSerializer().serializeToString(clone);
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W * S + '" height="' + H * S + '" viewBox="0 0 ' + W + ' ' + H + '">' +
        '<foreignObject x="0" y="0" width="' + W + '" height="' + H + '"><div xmlns="http://www.w3.org/1999/xhtml" style="width:' + W + 'px;background:#fff">' +
        '<style>' + css + '</style>' + body + '</div></foreignObject></svg>';
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('svg')); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); });
      if (img.decode) await img.decode().catch(() => {});
      await new Promise(r => setTimeout(r, 60));
      const hd0 = el.querySelector('.pd-head');
      const headMid = hd0 ? (hd0.getBoundingClientRect().top - top0 + hd0.offsetHeight / 2) : 0;
      const pdf = await this.newJsPdf();
      const blank = pdf.internal.getNumberOfPages();
      for (let i = 0; i < cuts.length - 1; i++) {
        const y = cuts[i], ph = pageHead[i], hd = ph ? ph.hh : 0, h = cuts[i + 1] - y + hd;
        const c = document.createElement('canvas');
        c.width = W * S; c.height = Math.ceil(h * S);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        if (ph) ctx.drawImage(img, 0, ph.ht * S, W * S, hd * S, 0, 0, W * S, hd * S);
        ctx.drawImage(img, 0, y * S, W * S, (h - hd) * S, 0, hd * S, W * S, (h - hd) * S);
        if (i === 0 && headMid) {
          // تأكد أن الرأس البرتقالي ظهر فعلاً، وإلا نستخدم الطريقة البديلة
          const px = ctx.getImageData(Math.round(W * S * 0.05), Math.round(headMid * S), 1, 1).data;
          if (!(px[0] > 180 && px[2] < 120 && px[0] - px[2] > 100)) throw new Error('render check failed');
        }
        const data = c.toDataURL('image/jpeg', 0.92); // يرمي خطأ لو المتصفح منع القراءة ← نستخدم البديل
        pdf.addPage('a4', 'portrait');
        pdf.addImage(data, 'JPEG', M.x, M.t, pageW, h * pageW / W);
      }
      for (let k = blank; k >= 1; k--) pdf.deletePage(k);
      return pdf.output('blob');
    },
    // البديل: أداة html2pdf مع وضع كل كلمة في عنصر مستقل حتى لا تضيع المسافات
    async canvasPdf(box) {
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) if (/\S/.test(walker.currentNode.nodeValue) && /\s/.test(walker.currentNode.nodeValue)) nodes.push(walker.currentNode);
      nodes.forEach(n => {
        const frag = document.createDocumentFragment();
        n.nodeValue.split(/(\s+)/).forEach(part => {
          if (!part) return;
          const sp = document.createElement('span');
          sp.textContent = /^\s+$/.test(part) ? ' ' : part;
          frag.appendChild(sp);
        });
        n.parentNode.replaceChild(frag, n);
      });
      return html2pdf().set({
        margin: [10, 8, 10, 8],
        image: { type: 'jpeg', quality: 0.95 },
        html2canvas: { scale: 2, backgroundColor: '#ffffff', useCORS: true },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
        pagebreak: { mode: ['css', 'legacy'], avoid: ['tr', '.pd-card', '.pd-sign', 'h3', '.pd-head'] }
      }).from(box.firstElementChild).outputPdf('blob');
    },
    async sharePdf() {
      const p = this.pdfReady;
      try {
        await navigator.share({ files: [p.file], title: p.title });
      } catch (e) {
        if (e.name !== 'AbortError') this.notify('تعذّرت المشاركة، استخدم "تنزيل" ثم أرسل الملف', 'error');
      }
    },
    downloadPdf() { const p = this.pdfReady; const a = document.createElement('a'); a.href = p.url; a.download = p.name; document.body.appendChild(a); a.click(); a.remove(); },
    closePdf() { this.modal = this._pdfBack && this._pdfBack !== 'pdf' ? this._pdfBack : ''; },

    // ============ نسخ احتياطي وتصدير ============
    stamp() { const d = new Date(); return todayStr() + '_' + String(d.getHours()).padStart(2, '0') + '-' + String(d.getMinutes()).padStart(2, '0'); },
    download(blob, name) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    },
    backup() {
      const dump = { app: 'khordalite', version: 2, exportedAt: new Date().toISOString(), meta: this.meta };
      COLLECTIONS.forEach(c => { dump[c] = this.data[c]; });
      this.download(new Blob([JSON.stringify(dump)], { type: 'application/json' }), 'khordalite-backup-' + this.stamp() + '.json');
    },
    restore(ev) {
      const file = ev.target.files[0];
      ev.target.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        let dump;
        try { dump = JSON.parse(reader.result); if (dump.app !== 'khordalite' || !Array.isArray(dump.moves)) throw new Error(); } catch (e) { return this.notify('الملف غير صالح', 'error'); }
        this.ask('سيتم استبدال كل البيانات الحالية بالنسخة (' + dump.moves.length + ' حركة). متابعة؟', () => this.run(async () => {
          const ops = [];
          COLLECTIONS.forEach(c => {
            const keep = new Set((dump[c] || []).map(r => r.id));
            this.data[c].filter(r => !keep.has(r.id)).forEach(r => ops.push({ op: 'del', col: c, id: r.id }));
            (dump[c] || []).forEach(rec => ops.push({ op: 'set', col: c, rec }));
          });
          if (dump.meta && dump.meta.name) ops.push({ op: 'meta', patch: { name: dump.meta.name, ...(dump.meta.defaultCashbox ? { defaultCashbox: dump.meta.defaultCashbox } : {}) } });
          for (let i = 0; i < ops.length; i += 400) await this.store.commit(ops.slice(i, i + 400));
        }, 'تم استرجاع النسخة'));
      };
      reader.readAsText(file);
    },
    exportExcel() {
      if (!window.XLSX) return this.notify('مكتبة Excel غير متاحة', 'error');
      const wb = XLSX.utils.book_new();
      const add = (rows, name) => { const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{}]); ws['!views'] = [{ RTL: true }]; XLSX.utils.book_append_sheet(wb, ws, name); };
      const stock = [];
      this.data.items.forEach(i => this.data.warehouses.forEach(w => { const q = this.stockOf(i.id, w.id); if (q) stock.push({ 'الصنف': i.name, 'المخزن': w.name, 'الكمية': q, 'الوحدة': i.unit, [i.packName || 'عبوات']: N(i.perPack) > 1 ? R(q / N(i.perPack)) : '' }); }));
      add(stock, 'المخزون');
      const mv = [];
      this.data.moves.slice().sort((a, b) => a.date.localeCompare(b.date)).forEach(m => m.lines.forEach(l => mv.push({
        'رقم': this.moveNo(m), 'التاريخ': m.date, 'النوع': this.moveLabel(m.type), 'من مخزن': this.whName(m.warehouseId), 'إلى مخزن': m.toWarehouseId ? this.whName(m.toWarehouseId) : '',
        'الحساب': this.moveParty(m), 'الصنف': this.itemName(l.itemId), 'العبوات': l.packs, 'قطع العبوة': l.perPack, 'الكمية': l.qty, 'سعر القطعة': l.price || '', 'القيمة': l.value || '',
        'السيارة': m.vehicle || '', 'ملاحظات': m.notes || '', 'المستخدم': m.user
      })));
      add(mv, 'الحركات');
      add(this.data.expenses.slice().sort((a, b) => a.date.localeCompare(b.date)).map(e => ({ 'التاريخ': e.date, 'التصنيف': e.category, 'البيان': e.description, 'المبلغ': e.amount, 'الحساب': this.accName(e.accountId), 'الدفع': e.cashboxId ? this.cbName(e.cashboxId) : 'على الحساب', 'تلقائي': e.auto ? 'نعم' : '' })), 'المصروفات');
      add(this.data.vouchers.map(v => ({ 'التاريخ': v.date, 'النوع': v.quick ? (v.type === 'قبض' ? 'معاملة سريعة - داخل' : 'معاملة سريعة - خارج') : v.type, 'الحساب': v.quick ? '' : this.accName(v.accountId), 'الخزنة': this.cbName(v.cashboxId), 'المبلغ': v.amount, 'ملاحظات': v.notes })), 'السندات');
      add(this.data.entries.filter(e => !e.toAccountId).map(e => ({ 'التاريخ': e.date, 'الحساب': this.accName(e.accountId), 'النوع': e.side, 'المبلغ': e.amount, 'البيان': e.notes })), 'التسويات');
      add(this.data.entries.filter(e => e.toAccountId).map(e => ({ 'التاريخ': e.date, 'من حساب (له)': this.accName(e.accountId), 'إلى حساب (عليه)': this.accName(e.toAccountId), 'المبلغ': e.amount, 'البيان': e.notes })), 'تحويلات الحسابات');
      add(this.data.accounts.map(a => { const b = this.accountBalance(a.id); return { 'الاسم': a.name, 'النوع': a.kind, 'الهاتف': a.phone, 'عليه': b > 0 ? b : '', 'له': b < 0 ? -b : '' }; }), 'الحسابات');
      add(this.data.cashboxes.map(c => ({ 'الخزنة': c.name, 'الرصيد': this.cashboxBalance(c.id), 'الحالة': this.cbText(this.cashboxBalance(c.id)) })), 'الخزائن');
      wb.Workbook = { Views: [{ RTL: true }] };
      XLSX.writeFile(wb, 'khordalite-' + this.stamp() + '.xlsx');
    }
  };
}

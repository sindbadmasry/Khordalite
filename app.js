/* خردة لايت — مخازن + حسابات بدون أرباح وبدون فواتير
 * - الحركات: استلام / بيع / نقل بين المخازن، بالعبوات (عدد العبوات × قطع العبوة) وسعر القطعة اختياري.
 * - قيمة الحركة تُسجَّل في حساب الطرف (للمورد / على العميل).
 * - أجور النقل والتحميل في الحركة تُسجَّل مصروفات تلقائياً على حساب العامل.
 * - الحسابات: عملاء، موردين، ورش، عمال — كشف حساب عليه / له، سندات قبض وصرف، قيود يدوية، رواتب.
 */
const APP_VERSION = '2.0.0';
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
    data: { warehouses: [], cashboxes: [], items: [], accounts: [], moves: [], expenses: [], vouchers: [], entries: [], transfers: [], members: [] },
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
    mf: null, ef: null, vf: null, enf: null, tf: null, af: null, itf: null, whf: null, cbf: null, uf: null, prf: null,
    pwf: { old: '', new1: '', new2: '' },

    // عرض
    moveView: null,
    ledger: null,          // { kind: 'account' | 'cashbox', id }
    stockWh: '',
    accFilter: { kind: '', q: '', bal: '' },
    moveFilter: { type: '', q: '', from: '', to: '', wh: '' },
    expFilter: { q: '', from: '', to: '', cat: '' },
    rep: { from: '', to: '' },

    init() {
      this.store = createStore();
      this.mode = this.store.mode;
      const d = new Date();
      this.rep.from = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-01';
      this.rep.to = todayStr();
      window.addEventListener('online', () => (this.online = true));
      window.addEventListener('offline', () => (this.online = false));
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
    commit(ops) { return this.store.commit(ops); },

    // ============ الدخول والإعداد ============
    login() {
      const f = this.loginForm;
      if (!f.email.trim() || !f.password) return this.notify('أدخل البريد وكلمة المرور', 'error');
      this.run(() => this.store.signIn(f.email.trim(), f.password)).then(() => { this.loginForm.password = ''; this.tab = 'home'; });
    },
    logout() { this.store.signOut(); this.tab = 'home'; },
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
    get defaultCb() { return (this.data.cashboxes[0] || {}).id || ''; },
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
    stockOf(itemId, whId, exceptMoveId) {
      let q = 0;
      for (const m of this.data.moves) {
        if (m.id === exceptMoveId) continue;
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
        accountId: '', vehicle: '', notes: '',
        lines: [this.emptyLine()],
        workers: type === 'in' ? [this.emptyWorker('نقل')] : []
      };
      this.modal = 'move';
    },
    emptyLine() { return { itemId: '', packs: '', perPack: '', price: '' }; },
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
        accountId: mf.type === 'transfer' ? '' : (mf.accountId || ''),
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
        (!q || this.moveNo(m).includes(q) || (m.notes || '').includes(q) || (m.vehicle || '').includes(q) || this.accName(m.accountId).includes(q) ||
          m.lines.some(l => this.itemName(l.itemId).includes(q)) || (m.workers || []).some(w => this.accName(w.accountId).includes(q)))));
    },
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
    editVoucher(v) { this.vf = { ...v }; this.modal = 'voucher'; },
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
      this.data.entries.filter(e => e.accountId === id).forEach(e => rows.push({
        date: e.date, desc: 'تسوية: ' + e.notes, a: e.side === 'عليه' ? N(e.amount) : 0, b: e.side === 'له' ? N(e.amount) : 0, ref: { kind: 'entry', rec: e }
      }));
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
        ['expenses', 'vouchers', 'entries'].some(c => this.data[c].some(x => x.accountId === a.id));
      if (used) return this.notify('للحساب حركات، يمكنك إيقافه بدلاً من الحذف', 'error');
      this.deleteRecord('accounts', a, a.name);
    },
    openLedger(kind, id) { this.ledger = { kind, id }; },
    get ledgerRows() {
      if (!this.ledger) return [];
      return this.ledger.kind === 'account' ? this.accountRows(this.ledger.id) : this.cashboxRows(this.ledger.id);
    },
    ledgerEdit(r) {
      if (!r.ref || !this.isAdmin) return;
      const { kind, rec } = r.ref;
      this.ledger = null;
      if (kind === 'move') this.moveView = rec;
      if (kind === 'expense') this.editExpense(rec);
      if (kind === 'voucher') this.editVoucher(rec);
      if (kind === 'entry') this.editEntry(rec);
      if (kind === 'transfer') this.deleteRecord('transfers', rec, 'التحويل');
    },
    shareLedger() {
      const rows = this.ledgerRows;
      const isAcc = this.ledger.kind === 'account';
      const title = isAcc ? 'كشف حساب: ' + this.accName(this.ledger.id) : 'كشف خزنة: ' + this.cbName(this.ledger.id);
      const final = rows.length ? rows[rows.length - 1].balance : 0;
      const text = [this.companyName, title, 'حتى ' + todayStr(), '',
        ...rows.map(r => (r.date || 'سابق') + ' — ' + r.desc + ' — ' + (r.a ? (isAcc ? 'عليه ' : 'وارد ') + this.fmt(r.a) : '') + (r.a && r.b ? ' / ' : '') + (r.b ? (isAcc ? 'له ' : 'منصرف ') + this.fmt(r.b) : '')),
        '', 'الرصيد: ' + (isAcc ? this.balText(final) : this.fmt(final))].join('\n');
      if (navigator.share) navigator.share({ title, text }).catch(() => {});
      else navigator.clipboard.writeText(text).then(() => this.notify('تم نسخ الكشف'));
    },

    // ============ الخزائن ============
    cashboxRows(id) {
      const cb = this.byId('cashboxes', id) || {};
      const rows = [];
      if (N(cb.opening)) rows.push({ date: '', desc: 'رصيد سابق', a: Math.max(N(cb.opening), 0), b: Math.max(-N(cb.opening), 0) });
      this.data.vouchers.filter(v => v.cashboxId === id).forEach(v => rows.push({ date: v.date, desc: 'سند ' + v.type + ' - ' + this.accName(v.accountId) + (v.notes ? ' (' + v.notes + ')' : ''), a: v.type === 'قبض' ? N(v.amount) : 0, b: v.type === 'صرف' ? N(v.amount) : 0, ref: { kind: 'voucher', rec: v } }));
      this.data.expenses.filter(e => e.cashboxId === id).forEach(e => rows.push({ date: e.date, desc: 'مصروف ' + e.category + ': ' + e.description + (e.accountId ? ' — ' + this.accName(e.accountId) : ''), a: 0, b: N(e.amount), ref: { kind: 'expense', rec: e } }));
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
      this.run(() => this.commit(ops), 'تم تسجيل رواتب ' + rows.length + ' عامل بإجمالي ' + this.fmt(this.payrollTotal)).then(r => { if (r !== false) { this.prf = null; this.tab = 'accounts'; } });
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
    newCb() { this.cbf = { id: '', name: '', opening: '' }; this.modal = 'cb'; },
    editCb(c) { this.cbf = { ...c }; this.modal = 'cb'; },
    saveCb() {
      const f = this.cbf;
      if (!f.name.trim()) return this.notify('أدخل اسم الخزنة', 'error');
      const rec = { id: f.id || rid('CB'), name: f.name.trim(), opening: R(N(f.opening)) };
      this.run(() => this.commit([{ op: 'set', col: 'cashboxes', rec }]), 'تم الحفظ').then(r => { if (r !== false) this.modal = ''; });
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
      const vch = this.data.vouchers.filter(v => this.inRange(v.date, from, to));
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
      moves.filter(m => m.type === 'in' && m.accountId).forEach(m => {
        const k = m.accountId;
        byAcc[k] = byAcc[k] || { name: this.accName(k), count: 0, packs: 0, value: 0 };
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
        expTotal: this.sum(exps), received: this.sum(vch.filter(v => v.type === 'قبض')), paid: this.sum(vch.filter(v => v.type === 'صرف')),
        cashExp: this.sum(exps.filter(e => e.cashboxId))
      };
    },
    get todayStats() {
      const t = todayStr();
      const mv = this.data.moves.filter(m => m.date === t);
      return { in: mv.filter(m => m.type === 'in').length, out: mv.filter(m => m.type === 'out').length, exp: this.sum(this.data.expenses.filter(e => e.date === t)) };
    },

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
          if (dump.meta && dump.meta.name) ops.push({ op: 'meta', patch: { name: dump.meta.name } });
          for (let i = 0; i < ops.length; i += 400) await this.commit(ops.slice(i, i + 400));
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
        'الحساب': this.accName(m.accountId), 'الصنف': this.itemName(l.itemId), 'العبوات': l.packs, 'قطع العبوة': l.perPack, 'الكمية': l.qty, 'سعر القطعة': l.price || '', 'القيمة': l.value || '',
        'السيارة': m.vehicle || '', 'ملاحظات': m.notes || '', 'المستخدم': m.user
      })));
      add(mv, 'الحركات');
      add(this.data.expenses.slice().sort((a, b) => a.date.localeCompare(b.date)).map(e => ({ 'التاريخ': e.date, 'التصنيف': e.category, 'البيان': e.description, 'المبلغ': e.amount, 'الحساب': this.accName(e.accountId), 'الدفع': e.cashboxId ? this.cbName(e.cashboxId) : 'على الحساب', 'تلقائي': e.auto ? 'نعم' : '' })), 'المصروفات');
      add(this.data.vouchers.map(v => ({ 'التاريخ': v.date, 'النوع': v.type, 'الحساب': this.accName(v.accountId), 'الخزنة': this.cbName(v.cashboxId), 'المبلغ': v.amount, 'ملاحظات': v.notes })), 'السندات');
      add(this.data.entries.map(e => ({ 'التاريخ': e.date, 'الحساب': this.accName(e.accountId), 'النوع': e.side, 'المبلغ': e.amount, 'البيان': e.notes })), 'التسويات');
      add(this.data.accounts.map(a => { const b = this.accountBalance(a.id); return { 'الاسم': a.name, 'النوع': a.kind, 'الهاتف': a.phone, 'عليه': b > 0 ? b : '', 'له': b < 0 ? -b : '' }; }), 'الحسابات');
      add(this.data.cashboxes.map(c => ({ 'الخزنة': c.name, 'الرصيد': this.cashboxBalance(c.id) })), 'الخزائن');
      wb.Workbook = { Views: [{ RTL: true }] };
      XLSX.writeFile(wb, 'khordalite-' + this.stamp() + '.xlsx');
    }
  };
}

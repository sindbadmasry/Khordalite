/* خردة لايت - نسخة مخففة من نظام إدارة مخازن الخردة
 * كل البيانات محفوظة على الجهاز (localStorage) ولا تحتاج إنترنت.
 * الفكرة: حركات دخول وخروج بالكمية فقط (بدون بيع وشراء وأسعار)،
 * وأجور العمال في كل حركة تُسجَّل تلقائياً كمصروفات.
 */
const DB_KEY = 'khordalite_db';
const SESSION_KEY = 'khordalite_session';
const APP_VERSION = '1.0.0';

const EMPTY_DB = () => ({
  version: 1,
  settings: { companyName: '', partiesEnabled: false, nextIn: 1, nextOut: 1 },
  users: [],
  items: [],
  workers: [],
  parties: [],
  moves: [],
  expenses: [],
  workerPays: []
});

function uid(prefix) {
  return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function today() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function num(v) {
  const n = parseFloat(String(v ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(',', '.'));
  return isFinite(n) ? n : 0;
}

function round2(n) { return Math.round(n * 100) / 100; }

async function hashPass(text) {
  const data = new TextEncoder().encode('khordalite:' + text);
  if (window.crypto && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 5381;
  for (const b of data) h = ((h << 5) + h + b) >>> 0;
  return 'x' + h.toString(16);
}

function loadDb() {
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (!raw) return EMPTY_DB();
    const db = Object.assign(EMPTY_DB(), JSON.parse(raw));
    db.settings = Object.assign(EMPTY_DB().settings, db.settings);
    return db;
  } catch (e) {
    return EMPTY_DB();
  }
}

function khordaLite() {
  return {
    db: loadDb(),
    user: null,
    tab: 'home',
    toast: { show: false, message: '', type: 'ok' },
    modal: '',
    confirmBox: { show: false, text: '', action: null },

    // نماذج
    setupForm: { company: '', username: 'admin', password: '', password2: '' },
    loginForm: { username: '', password: '' },
    mf: null,          // نموذج الحركة
    ef: null,          // نموذج المصروف
    wf: null,          // نموذج العامل
    itf: null,         // نموذج الصنف
    pf: null,          // نموذج المورد / العميل
    payf: null,        // نموذج صرف للعامل
    uf: null,          // نموذج المستخدم
    pwf: { old: '', new1: '', new2: '' },

    // فلاتر
    moveFilter: { type: '', q: '', from: '', to: '' },
    expFilter: { kind: '', q: '', from: '', to: '' },
    rep: { from: '', to: '' },
    workerView: null,
    moveView: null,
    _returnToMove: false,

    init() {
      const s = localStorage.getItem(SESSION_KEY);
      if (s) {
        const u = this.db.users.find(x => x.username === s && x.active !== false);
        if (u) this.user = u;
      }
      const d = new Date();
      this.rep.from = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-01';
      this.rep.to = today();
      if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
        navigator.serviceWorker.register('sw.js').catch(() => {});
      }
    },

    // ============ عام ============
    save() {
      localStorage.setItem(DB_KEY, JSON.stringify(this.db));
    },
    notify(message, type = 'ok') {
      this.toast = { show: true, message, type };
      clearTimeout(this._t);
      this._t = setTimeout(() => (this.toast.show = false), 2600);
    },
    ask(text, action) {
      this.confirmBox = { show: true, text, action };
    },
    doConfirm() {
      const a = this.confirmBox.action;
      this.confirmBox.show = false;
      if (a) a();
    },
    get isAdmin() { return this.user && this.user.role === 'admin'; },
    get needsSetup() { return !this.db.users.length; },
    fmt(n) {
      return (Math.round(num(n) * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
    },
    inRange(date, from, to) {
      return (!from || date >= from) && (!to || date <= to);
    },

    // ============ الدخول ============
    async createCompany() {
      const f = this.setupForm;
      if (!f.company.trim()) return this.notify('أدخل اسم الشركة / المخزن', 'error');
      if (!f.username.trim()) return this.notify('أدخل اسم المستخدم', 'error');
      if (f.password.length < 4) return this.notify('كلمة المرور 4 أحرف على الأقل', 'error');
      if (f.password !== f.password2) return this.notify('كلمتا المرور غير متطابقتين', 'error');
      this.db.settings.companyName = f.company.trim();
      const u = { id: uid('U'), username: f.username.trim(), pass: await hashPass(f.password), role: 'admin', active: true };
      this.db.users.push(u);
      this.save();
      this.user = u;
      localStorage.setItem(SESSION_KEY, u.username);
      this.notify('تم إنشاء الشركة، ابدأ بإضافة الأصناف والعمال');
    },
    async login() {
      const f = this.loginForm;
      const u = this.db.users.find(x => x.username === f.username.trim());
      if (!u || u.pass !== await hashPass(f.password)) return this.notify('اسم المستخدم أو كلمة المرور غير صحيحة', 'error');
      if (u.active === false) return this.notify('هذا الحساب موقوف', 'error');
      this.user = u;
      localStorage.setItem(SESSION_KEY, u.username);
      this.loginForm = { username: '', password: '' };
      this.tab = 'home';
    },
    logout() {
      this.user = null;
      localStorage.removeItem(SESSION_KEY);
    },

    // ============ بحث بالأسماء ============
    itemName(id) { const i = this.db.items.find(x => x.id === id); return i ? i.name : '—'; },
    itemUnit(id) { const i = this.db.items.find(x => x.id === id); return i ? i.unit : ''; },
    workerName(id) { const w = this.db.workers.find(x => x.id === id); return w ? w.name : '—'; },
    partyName(id) { const p = this.db.parties.find(x => x.id === id); return p ? p.name : ''; },
    moveNo(m) { return (m.type === 'in' ? 'د-' : 'خ-') + m.no; },
    get activeItems() { return this.db.items.filter(i => i.active !== false); },
    get activeWorkers() { return this.db.workers.filter(w => w.active !== false); },
    partiesFor(type) {
      const want = type === 'in' ? 'مورد' : 'عميل';
      return this.db.parties.filter(p => p.kind === want || p.kind === 'الاثنين');
    },

    // ============ المخزون ============
    stockOf(itemId, exceptMoveId) {
      let q = 0;
      for (const m of this.db.moves) {
        if (m.id === exceptMoveId) continue;
        for (const l of m.lines) if (l.itemId === itemId) q += m.type === 'in' ? num(l.qty) : -num(l.qty);
      }
      for (const i of this.db.items) if (i.id === itemId) q += num(i.opening);
      return round2(q);
    },
    get stockList() {
      return this.db.items.map(i => ({ ...i, qty: this.stockOf(i.id) }));
    },

    // ============ الحركات ============
    newMove(type) {
      if (!this.activeItems.length) {
        this.notify('أضف صنفاً واحداً على الأقل أولاً', 'error');
        this.tab = 'items';
        return;
      }
      this.mf = {
        id: '', type, date: today(), partyId: '', notes: '', vehicle: '',
        lines: [{ itemId: '', qty: '' }],
        workers: []
      };
      this.modal = 'move';
    },
    editMove(m) {
      this.mf = JSON.parse(JSON.stringify(m));
      if (!this.mf.workers) this.mf.workers = [];
      this.moveView = null;
      this.modal = 'move';
    },
    moveTotalQty(mf) {
      return round2(mf.lines.reduce((s, l) => s + num(l.qty), 0));
    },
    workerLineAmount(mf, w) {
      return w.mode === 'rate' ? round2(num(w.rate) * this.moveTotalQty(mf)) : round2(num(w.amount));
    },
    moveWorkersTotal(mf) {
      return round2((mf.workers || []).reduce((s, w) => s + this.workerLineAmount(mf, w), 0));
    },
    addWorkerLine() {
      this.mf.workers.push({ workerId: '', task: this.mf.type === 'in' ? 'تنزيل' : 'تحميل', mode: 'fixed', amount: '', rate: '' });
    },
    saveMove() {
      const mf = this.mf;
      const lines = mf.lines.filter(l => l.itemId || num(l.qty));
      if (!lines.length) return this.notify('أضف صنفاً واحداً على الأقل', 'error');
      for (const l of lines) {
        if (!l.itemId) return this.notify('اختر الصنف في كل سطر', 'error');
        if (num(l.qty) <= 0) return this.notify('أدخل كمية صحيحة لـ ' + this.itemName(l.itemId), 'error');
      }
      // الرصيد بعد الحفظ لا يصبح بالسالب (خروج جديد، أو تقليل كمية دخول عند التعديل)
      const delta = {};
      lines.forEach(l => { delta[l.itemId] = (delta[l.itemId] || 0) + (mf.type === 'in' ? 1 : -1) * num(l.qty); });
      const old = mf.id ? this.db.moves.find(x => x.id === mf.id) : null;
      if (old) old.lines.forEach(l => { delta[l.itemId] = delta[l.itemId] || 0; });
      for (const id in delta) {
        const base = this.stockOf(id, mf.id);
        const after = base + delta[id];
        const before = this.stockOf(id);
        if (after < -1e-9 && after < before - 1e-9) {
          return this.notify('الرصيد غير كافٍ: ' + this.itemName(id) + ' (المتاح ' + this.fmt(Math.max(base, 0)) + ')', 'error');
        }
      }
      const workers = (mf.workers || []).filter(w => w.workerId || num(w.amount) || num(w.rate));
      for (const w of workers) {
        if (!w.workerId) return this.notify('اختر العامل في كل سطر من العمال', 'error');
        if (this.workerLineAmount(mf, w) <= 0) return this.notify('أدخل أجر ' + this.workerName(w.workerId), 'error');
      }
      const s = this.db.settings;
      const isNew = !mf.id;
      const rec = {
        id: mf.id || uid('M'),
        no: mf.no || (mf.type === 'in' ? s.nextIn++ : s.nextOut++),
        type: mf.type,
        date: mf.date || today(),
        partyId: mf.partyId || '',
        vehicle: (mf.vehicle || '').trim(),
        notes: (mf.notes || '').trim(),
        lines: lines.map(l => ({ itemId: l.itemId, qty: round2(num(l.qty)) })),
        workers: workers.map(w => ({
          workerId: w.workerId, task: (w.task || '').trim(), mode: w.mode,
          rate: w.mode === 'rate' ? num(w.rate) : '', amount: this.workerLineAmount(mf, w)
        })),
        user: mf.user || this.user.username,
        createdAt: mf.createdAt || new Date().toISOString(),
        updatedAt: isNew ? '' : new Date().toISOString()
      };
      if (isNew) this.db.moves.push(rec);
      else this.db.moves.splice(this.db.moves.findIndex(x => x.id === rec.id), 1, rec);
      this.syncMoveExpenses(rec);
      this.save();
      this.modal = '';
      const wt = this.moveWorkersTotal(rec);
      this.notify('تم حفظ ' + (rec.type === 'in' ? 'حركة الدخول ' : 'حركة الخروج ') + this.moveNo(rec) + (wt ? ' وتسجيل مصروف عمال ' + this.fmt(wt) : ''));
    },
    // كل سطر عامل في الحركة = مصروف تلقائي مرتبط بها
    syncMoveExpenses(m) {
      this.db.expenses = this.db.expenses.filter(e => e.moveId !== m.id);
      const label = (m.type === 'in' ? 'دخول ' : 'خروج ') + this.moveNo(m);
      const items = m.lines.map(l => this.itemName(l.itemId)).join('، ');
      m.workers.forEach((w, i) => {
        this.db.expenses.push({
          id: m.id + '-W' + i,
          date: m.date,
          category: 'أجور عمال',
          description: (w.task ? w.task + ' - ' : '') + label + ' (' + items + ')',
          amount: w.amount,
          workerId: w.workerId,
          moveId: m.id,
          auto: true,
          user: m.user,
          createdAt: m.createdAt
        });
      });
    },
    deleteMove(m) {
      this.ask('حذف الحركة ' + this.moveNo(m) + ' ومصروفات العمال المرتبطة بها؟', () => {
        if (m.type === 'in') {
          for (const l of m.lines) {
            const after = this.stockOf(l.itemId, m.id);
            if (after < -1e-9) return this.notify('لا يمكن الحذف: رصيد ' + this.itemName(l.itemId) + ' سيصبح بالسالب', 'error');
          }
        }
        this.db.moves = this.db.moves.filter(x => x.id !== m.id);
        this.db.expenses = this.db.expenses.filter(e => e.moveId !== m.id);
        this.save();
        this.moveView = null;
        this.notify('تم حذف الحركة');
      });
    },
    get filteredMoves() {
      const f = this.moveFilter;
      const q = f.q.trim();
      return this.db.moves
        .filter(m => (!f.type || m.type === f.type) && this.inRange(m.date, f.from, f.to))
        .filter(m => !q || this.moveNo(m).includes(q) || (m.notes || '').includes(q) || (m.vehicle || '').includes(q) ||
          this.partyName(m.partyId).includes(q) || m.lines.some(l => this.itemName(l.itemId).includes(q)) ||
          m.workers.some(w => this.workerName(w.workerId).includes(q)))
        .sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));
    },

    // ============ المصروفات ============
    newExpense() {
      this.ef = { id: '', date: today(), category: '', description: '', amount: '', workerId: '' };
      this.modal = 'expense';
    },
    editExpense(e) {
      if (e.auto) {
        const m = this.db.moves.find(x => x.id === e.moveId);
        if (m) return this.editMove(m);
      }
      this.ef = { ...e };
      this.modal = 'expense';
    },
    saveExpense() {
      const f = this.ef;
      if (!f.category.trim() && !f.description.trim()) return this.notify('أدخل التصنيف أو البيان', 'error');
      if (num(f.amount) <= 0) return this.notify('أدخل المبلغ', 'error');
      const rec = {
        id: f.id || uid('E'), date: f.date || today(), category: f.category.trim() || 'متنوعة',
        description: f.description.trim() || f.category.trim(), amount: round2(num(f.amount)),
        workerId: f.workerId || '', moveId: '', auto: false,
        user: f.user || this.user.username, createdAt: f.createdAt || new Date().toISOString()
      };
      if (f.id) this.db.expenses.splice(this.db.expenses.findIndex(x => x.id === f.id), 1, rec);
      else this.db.expenses.push(rec);
      this.save();
      this.modal = '';
      this.notify('تم حفظ المصروف');
    },
    deleteExpense(e) {
      if (e.auto) return this.notify('هذا مصروف تلقائي، عدّل أو احذف الحركة المرتبطة به', 'error');
      this.ask('حذف المصروف "' + e.description + '"؟', () => {
        this.db.expenses = this.db.expenses.filter(x => x.id !== e.id);
        this.save();
        this.notify('تم الحذف');
      });
    },
    get expenseCategories() {
      const set = new Set(['أجور عمال', 'نقل', 'كهرباء', 'إيجار', 'صيانة', 'متنوعة']);
      this.db.expenses.forEach(e => e.category && set.add(e.category));
      return [...set];
    },
    get filteredExpenses() {
      const f = this.expFilter;
      const q = f.q.trim();
      return this.db.expenses
        .filter(e => this.inRange(e.date, f.from, f.to))
        .filter(e => !f.kind || (f.kind === 'auto' ? e.auto : !e.auto))
        .filter(e => !q || (e.description || '').includes(q) || (e.category || '').includes(q) || this.workerName(e.workerId).includes(q))
        .sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));
    },
    sumAmount(list) { return round2(list.reduce((s, e) => s + num(e.amount), 0)); },

    // ============ العمال ============
    newWorker() { this.wf = { id: '', name: '', job: '', phone: '', opening: '', active: true, notes: '' }; this.modal = 'worker'; },
    editWorker(w) { this.wf = { ...w }; this.modal = 'worker'; },
    saveWorker() {
      const f = this.wf;
      const name = f.name.trim();
      if (!name) return this.notify('أدخل اسم العامل', 'error');
      if (this.db.workers.some(w => w.name === name && w.id !== f.id)) return this.notify('يوجد عامل بنفس الاسم', 'error');
      const rec = { ...f, name, job: f.job.trim(), phone: f.phone.trim(), opening: round2(num(f.opening)), id: f.id || uid('W') };
      if (f.id) this.db.workers.splice(this.db.workers.findIndex(x => x.id === f.id), 1, rec);
      else this.db.workers.push(rec);
      this.save();
      this.modal = '';
      this.notify('تم حفظ العامل');
    },
    deleteWorker(w) {
      const used = this.db.expenses.some(e => e.workerId === w.id) || this.db.workerPays.some(p => p.workerId === w.id);
      if (used) return this.notify('للعامل حركات، يمكنك إيقافه بدلاً من الحذف', 'error');
      this.ask('حذف العامل ' + w.name + '؟', () => {
        this.db.workers = this.db.workers.filter(x => x.id !== w.id);
        this.save();
        this.notify('تم الحذف');
      });
    },
    // المستحق = رصيد سابق + أجور الحركات + مصروفات يدوية باسمه، والمدفوع = ما صُرف له
    workerAccount(id) {
      const w = this.db.workers.find(x => x.id === id) || {};
      const earned = round2(num(w.opening) + this.db.expenses.filter(e => e.workerId === id).reduce((s, e) => s + num(e.amount), 0));
      const paid = round2(this.db.workerPays.filter(p => p.workerId === id).reduce((s, p) => s + num(p.amount), 0));
      return { earned, paid, due: round2(earned - paid) };
    },
    workerStatement(id) {
      const w = this.db.workers.find(x => x.id === id) || {};
      const rows = [];
      if (num(w.opening)) rows.push({ date: '', text: 'رصيد سابق', earn: num(w.opening), pay: 0 });
      this.db.expenses.filter(e => e.workerId === id).forEach(e => rows.push({ date: e.date, text: e.description, earn: num(e.amount), pay: 0, key: e.id }));
      this.db.workerPays.filter(p => p.workerId === id).forEach(p => rows.push({ date: p.date, text: 'صرف' + (p.notes ? ' - ' + p.notes : ''), earn: 0, pay: num(p.amount), key: p.id, pay_id: p.id }));
      rows.sort((a, b) => a.date.localeCompare(b.date));
      let bal = 0;
      rows.forEach(r => { bal = round2(bal + r.earn - r.pay); r.balance = bal; });
      return rows.reverse();
    },
    get workersDueTotal() {
      return round2(this.db.workers.reduce((s, w) => s + this.workerAccount(w.id).due, 0));
    },
    newPay(workerId) {
      const due = workerId ? this.workerAccount(workerId).due : 0;
      this.payf = { workerId: workerId || '', date: today(), amount: due > 0 ? due : '', notes: '' };
      this.modal = 'pay';
    },
    savePay() {
      const f = this.payf;
      if (!f.workerId) return this.notify('اختر العامل', 'error');
      if (num(f.amount) <= 0) return this.notify('أدخل المبلغ', 'error');
      this.db.workerPays.push({ id: uid('P'), workerId: f.workerId, date: f.date || today(), amount: round2(num(f.amount)), notes: f.notes.trim(), user: this.user.username, createdAt: new Date().toISOString() });
      this.save();
      this.modal = '';
      this.notify('تم تسجيل الصرف لـ ' + this.workerName(f.workerId));
    },
    deletePay(id) {
      this.ask('حذف عملية الصرف؟', () => {
        this.db.workerPays = this.db.workerPays.filter(p => p.id !== id);
        this.save();
        this.notify('تم الحذف');
      });
    },

    // ============ الأصناف ============
    newItem() { this.itf = { id: '', name: '', unit: 'كجم', opening: '', active: true }; this.modal = 'item'; },
    editItem(i) { this.itf = { ...i }; this.modal = 'item'; },
    saveItem() {
      const f = this.itf;
      const name = f.name.trim();
      if (!name) return this.notify('أدخل اسم الصنف', 'error');
      if (this.db.items.some(i => i.name === name && i.id !== f.id)) return this.notify('يوجد صنف بنفس الاسم', 'error');
      const rec = { ...f, name, unit: (f.unit || '').trim() || 'كجم', opening: round2(num(f.opening)), id: f.id || uid('I') };
      if (f.id) this.db.items.splice(this.db.items.findIndex(x => x.id === f.id), 1, rec);
      else this.db.items.push(rec);
      this.save();
      this.modal = '';
      this.notify('تم حفظ الصنف');
    },
    deleteItem(i) {
      if (this.db.moves.some(m => m.lines.some(l => l.itemId === i.id))) return this.notify('للصنف حركات، يمكنك إيقافه بدلاً من الحذف', 'error');
      this.ask('حذف الصنف ' + i.name + '؟', () => {
        this.db.items = this.db.items.filter(x => x.id !== i.id);
        this.save();
        this.notify('تم الحذف');
      });
    },

    // ============ الموردين والعملاء (اختياري) ============
    togglePartiesEnabled() {
      this.db.settings.partiesEnabled = !this.db.settings.partiesEnabled;
      this.save();
      this.notify(this.db.settings.partiesEnabled ? 'تم تفعيل الموردين والعملاء' : 'تم إخفاء الموردين والعملاء (البيانات السابقة محفوظة)');
    },
    newParty(kind) { this.pf = { id: '', name: '', kind: kind || 'مورد', phone: '', notes: '' }; this.modal = 'party'; },
    editParty(p) { this.pf = { ...p }; this.modal = 'party'; },
    saveParty() {
      const f = this.pf;
      const name = f.name.trim();
      if (!name) return this.notify('أدخل الاسم', 'error');
      if (this.db.parties.some(p => p.name === name && p.id !== f.id)) return this.notify('يوجد اسم مسجّل بالفعل', 'error');
      const rec = { ...f, name, phone: f.phone.trim(), id: f.id || uid('C') };
      if (f.id) this.db.parties.splice(this.db.parties.findIndex(x => x.id === f.id), 1, rec);
      else this.db.parties.push(rec);
      this.save();
      this.modal = this._returnToMove ? 'move' : '';
      if (this._returnToMove && this.mf) this.mf.partyId = rec.id;
      this._returnToMove = false;
      this.notify('تم الحفظ');
    },
    quickParty() {
      this._returnToMove = true;
      this.pf = { id: '', name: '', kind: this.mf.type === 'in' ? 'مورد' : 'عميل', phone: '', notes: '' };
      this.modal = 'party';
    },
    deleteParty(p) {
      if (this.db.moves.some(m => m.partyId === p.id)) return this.notify('مرتبط بحركات، لا يمكن حذفه', 'error');
      this.ask('حذف ' + p.name + '؟', () => {
        this.db.parties = this.db.parties.filter(x => x.id !== p.id);
        this.save();
        this.notify('تم الحذف');
      });
    },
    partyTotals(id) {
      const out = {};
      this.db.moves.filter(m => m.partyId === id).forEach(m => m.lines.forEach(l => {
        const k = l.itemId;
        out[k] = out[k] || { in: 0, out: 0 };
        out[k][m.type] += num(l.qty);
      }));
      return Object.entries(out).map(([itemId, v]) => ({ itemId, in: round2(v.in), out: round2(v.out) }));
    },

    // ============ التقارير ============
    get report() {
      const { from, to } = this.rep;
      const moves = this.db.moves.filter(m => this.inRange(m.date, from, to));
      const exps = this.db.expenses.filter(e => this.inRange(e.date, from, to));
      const items = this.db.items.map(i => {
        let qin = 0, qout = 0;
        moves.forEach(m => m.lines.forEach(l => { if (l.itemId === i.id) m.type === 'in' ? (qin += num(l.qty)) : (qout += num(l.qty)); }));
        return { name: i.name, unit: i.unit, in: round2(qin), out: round2(qout), balance: this.stockOf(i.id) };
      }).filter(r => r.in || r.out || r.balance);
      const byCat = {};
      exps.forEach(e => { byCat[e.category] = round2((byCat[e.category] || 0) + num(e.amount)); });
      const byWorker = this.db.workers.map(w => {
        const list = exps.filter(e => e.workerId === w.id);
        return { name: w.name, count: list.filter(e => e.auto).length, amount: this.sumAmount(list) };
      }).filter(r => r.amount);
      const pays = this.db.workerPays.filter(p => this.inRange(p.date, from, to));
      return {
        inCount: moves.filter(m => m.type === 'in').length,
        outCount: moves.filter(m => m.type === 'out').length,
        items,
        byCat: Object.entries(byCat).map(([k, v]) => ({ k, v })).sort((a, b) => b.v - a.v),
        byWorker: byWorker.sort((a, b) => b.amount - a.amount),
        expTotal: this.sumAmount(exps),
        autoTotal: this.sumAmount(exps.filter(e => e.auto)),
        paidTotal: this.sumAmount(pays)
      };
    },
    get todayStats() {
      const t = today();
      const moves = this.db.moves.filter(m => m.date === t);
      return {
        inCount: moves.filter(m => m.type === 'in').length,
        outCount: moves.filter(m => m.type === 'out').length,
        exp: this.sumAmount(this.db.expenses.filter(e => e.date === t))
      };
    },

    // ============ المستخدمين ============
    newUser() { this.uf = { id: '', username: '', password: '', role: 'user', active: true }; this.modal = 'user'; },
    editUser(u) { this.uf = { ...u, password: '' }; this.modal = 'user'; },
    async saveUser() {
      const f = this.uf;
      const username = f.username.trim();
      if (!username) return this.notify('أدخل اسم المستخدم', 'error');
      if (this.db.users.some(u => u.username === username && u.id !== f.id)) return this.notify('اسم المستخدم مستخدم بالفعل', 'error');
      if (!f.id && f.password.length < 4) return this.notify('كلمة المرور 4 أحرف على الأقل', 'error');
      if (f.id === this.user.id && (f.role !== 'admin' || !f.active)) return this.notify('لا يمكنك إيقاف حسابك أو تغيير صلاحيته', 'error');
      const old = this.db.users.find(u => u.id === f.id);
      const rec = { id: f.id || uid('U'), username, role: f.role, active: f.active, pass: f.password ? await hashPass(f.password) : old.pass };
      if (old) this.db.users.splice(this.db.users.indexOf(old), 1, rec);
      else this.db.users.push(rec);
      if (rec.id === this.user.id) { this.user = rec; localStorage.setItem(SESSION_KEY, rec.username); }
      this.save();
      this.modal = '';
      this.notify('تم حفظ المستخدم');
    },
    async changePassword() {
      const f = this.pwf;
      if (this.user.pass !== await hashPass(f.old)) return this.notify('كلمة المرور الحالية غير صحيحة', 'error');
      if (f.new1.length < 4) return this.notify('كلمة المرور 4 أحرف على الأقل', 'error');
      if (f.new1 !== f.new2) return this.notify('كلمتا المرور غير متطابقتين', 'error');
      const u = this.db.users.find(x => x.id === this.user.id);
      u.pass = await hashPass(f.new1);
      this.user = u;
      this.save();
      this.pwf = { old: '', new1: '', new2: '' };
      this.modal = '';
      this.notify('تم تغيير كلمة المرور');
    },
    saveCompanyName() {
      this.db.settings.companyName = (this.db.settings.companyName || '').trim();
      this.save();
      this.notify('تم الحفظ');
    },

    // ============ النسخ الاحتياطي والتصدير ============
    stampName() {
      const d = new Date();
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + '_' +
        String(d.getHours()).padStart(2, '0') + '-' + String(d.getMinutes()).padStart(2, '0');
    },
    download(blob, name) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    },
    backup() {
      const data = JSON.stringify({ app: 'khordalite', exportedAt: new Date().toISOString(), db: this.db }, null, 1);
      this.download(new Blob([data], { type: 'application/json' }), 'khordalite-backup-' + this.stampName() + '.json');
      this.db.settings.lastBackup = new Date().toISOString();
      this.save();
      this.notify('تم تنزيل النسخة الاحتياطية');
    },
    restore(ev) {
      const file = ev.target.files[0];
      ev.target.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          const db = parsed.db || parsed;
          if (!Array.isArray(db.moves) || !Array.isArray(db.users)) throw new Error();
          this.ask('سيتم استبدال كل البيانات الحالية بمحتوى النسخة (' + db.moves.length + ' حركة). متابعة؟', () => {
            this.db = Object.assign(EMPTY_DB(), db);
            this.db.settings = Object.assign(EMPTY_DB().settings, db.settings);
            this.save();
            const u = this.db.users.find(x => x.username === this.user.username);
            if (!u) this.logout(); else this.user = u;
            this.notify('تم استرجاع النسخة');
          });
        } catch (e) {
          this.notify('الملف غير صالح', 'error');
        }
      };
      reader.readAsText(file);
    },
    exportExcel() {
      if (!window.XLSX) return this.notify('مكتبة Excel غير متاحة', 'error');
      const pe = this.db.settings.partiesEnabled;
      const moveRows = [];
      this.db.moves.slice().sort((a, b) => a.date.localeCompare(b.date)).forEach(m => m.lines.forEach(l => {
        const r = { 'رقم الحركة': this.moveNo(m), 'التاريخ': m.date, 'النوع': m.type === 'in' ? 'دخول' : 'خروج', 'الصنف': this.itemName(l.itemId), 'الكمية': l.qty, 'الوحدة': this.itemUnit(l.itemId) };
        if (pe) r['المورد / العميل'] = this.partyName(m.partyId);
        r['السيارة'] = m.vehicle || '';
        r['ملاحظات'] = m.notes || '';
        r['المستخدم'] = m.user;
        moveRows.push(r);
      }));
      const expRows = this.db.expenses.slice().sort((a, b) => a.date.localeCompare(b.date)).map(e => ({
        'التاريخ': e.date, 'التصنيف': e.category, 'البيان': e.description, 'المبلغ': e.amount,
        'العامل': e.workerId ? this.workerName(e.workerId) : '', 'تلقائي من حركة': e.auto ? 'نعم' : '', 'المستخدم': e.user
      }));
      const stockRows = this.stockList.map(i => ({ 'الصنف': i.name, 'الوحدة': i.unit, 'الرصيد': i.qty }));
      const workerRows = this.db.workers.map(w => {
        const a = this.workerAccount(w.id);
        return { 'العامل': w.name, 'المهنة': w.job, 'التليفون': w.phone, 'المستحق': a.earned, 'المدفوع': a.paid, 'الباقي': a.due };
      });
      const payRows = this.db.workerPays.map(p => ({ 'التاريخ': p.date, 'العامل': this.workerName(p.workerId), 'المبلغ': p.amount, 'ملاحظات': p.notes }));
      const wb = XLSX.utils.book_new();
      const add = (rows, name) => {
        const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{}]);
        ws['!views'] = [{ RTL: true }];
        XLSX.utils.book_append_sheet(wb, ws, name);
      };
      add(stockRows, 'المخزون');
      add(moveRows, 'الحركات');
      add(expRows, 'المصروفات');
      add(workerRows, 'العمال');
      add(payRows, 'صرف العمال');
      if (!wb.Workbook) wb.Workbook = {};
      wb.Workbook.Views = [{ RTL: true }];
      XLSX.writeFile(wb, 'khordalite-' + this.stampName() + '.xlsx');
    }
  };
}

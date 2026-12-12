/* طبقة البيانات: نفس الواجهة لوضعين
 *  - firebase: Firestore + Firebase Auth (خطة Spark المجانية)، يعمل أوفلاين ويزامن عند رجوع الإنترنت.
 *  - local: تجريبي على الجهاز فقط (localStorage) عند عدم إدخال إعدادات Firebase.
 * شركة واحدة لكل مشروع Firebase.
 */
const LOG_KEEP = 100; // عدد العمليات المحفوظة في السجل
const COLLECTIONS = ['warehouses', 'cashboxes', 'items', 'accounts', 'moves', 'expenses', 'vouchers', 'entries', 'transfers'];
const FB_CONFIG_KEY = 'khordalite_fb_config';

function rid(prefix) {
  return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function readFbConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(FB_CONFIG_KEY) || 'null');
    if (saved && saved.apiKey && saved.projectId) return saved;
  } catch (e) { /* تجاهل */ }
  const c = (window.KHORDALITE_CONFIG || {}).firebase;
  return c && c.apiKey && c.projectId ? c : null;
}

/* ===================== Firebase ===================== */
class FirebaseStore {
  constructor(config) {
    this.mode = 'firebase';
    this.config = config;
    this.app = firebase.apps.length ? firebase.app() : firebase.initializeApp(config);
    this.auth = this.app.auth();
    this.fs = this.app.firestore();
    const emu = new URLSearchParams(location.search).get('emu');
    if (emu) {
      this.fs.useEmulator('localhost', 8080);
      this.auth.useEmulator('http://localhost:9099', { disableWarnings: true });
      this.emu = true;
    } else {
      this.fs.enablePersistence({ synchronizeTabs: true }).catch(() => {});
    }
    this.unsubs = [];
  }
  // العضوية تُقرأ من الخادم عند الاتصال (لا نعتمد على نسخة محلية لم يؤكدها الخادم)
  async readMember(u) {
    const ref = this.fs.doc('members/' + u.uid);
    let m;
    try { m = await ref.get({ source: navigator.onLine ? 'server' : 'default' }); } catch (e) { m = await ref.get(); }
    return m.exists ? { uid: u.uid, email: u.email, ...m.data() } : { uid: u.uid, email: u.email, missing: true };
  }
  async refreshMember() {
    const u = this.auth.currentUser;
    if (!u || !this.authCb) return;
    this.authCb(await this.readMember(u));
  }
  onAuth(cb) {
    this.authCb = cb;
    return this.auth.onAuthStateChanged(async u => {
      if (!u) return cb(null);
      if (this.founding) return;
      try {
        cb(await this.readMember(u));
      } catch (e) {
        cb({ uid: u.uid, email: u.email, error: e.message });
      }
    });
  }
  async companyExists() {
    // القراءة تحتاج تسجيل دخول؛ نستخدمها بعد الدخول فقط
    const d = await this.fs.doc('meta/company').get();
    return d.exists;
  }
  async signIn(email, password) {
    await this.auth.signInWithEmailAndPassword(email, password);
  }
  async signOut() {
    this.stop();
    await this.auth.signOut();
  }
  async createCompany(name, email, password, displayName) {
    this.founding = true;
    try { return await this._createCompany(name, email, password, displayName); } finally { this.founding = false; }
  }
  async _createCompany(name, email, password, displayName) {
    let cred, created = true;
    try {
      cred = await this.auth.createUserWithEmailAndPassword(email, password);
    } catch (e) {
      if (e.code !== 'auth/email-already-in-use') throw e;
      cred = await this.auth.signInWithEmailAndPassword(email, password);
      created = false;
    }
    const uid = cred.user.uid;
    const b = this.fs.batch();
    b.set(this.fs.doc('members/' + uid), { email, name: displayName || email, role: 'admin', active: true });
    b.set(this.fs.doc('meta/company'), { name, createdAt: new Date().toISOString(), owner: uid, settings: {} });
    b.set(this.fs.doc('warehouses/WH-MAIN'), { id: 'WH-MAIN', name: 'المخزن الرئيسي' });
    b.set(this.fs.doc('cashboxes/CB-MAIN'), { id: 'CB-MAIN', name: 'الخزنة', opening: 0 });
    try {
      await b.commit();
    } catch (e) {
      // الشركة موجودة بالفعل: لا نترك حساب دخول بلا صلاحية
      if (created) await cred.user.delete().catch(() => {});
      await this.auth.signOut().catch(() => {});
      throw e;
    }
    return uid;
  }
  // إنشاء حساب موظف بدون تسجيل خروج المدير (تطبيق ثانوي)
  async addMember(email, password, role, name) {
    const sec = firebase.apps.find(a => a.name === 'secondary') || firebase.initializeApp(this.config, 'secondary');
    const auth2 = sec.auth();
    if (this.emu) auth2.useEmulator('http://localhost:9099', { disableWarnings: true });
    const cred = await auth2.createUserWithEmailAndPassword(email, password);
    const uid = cred.user.uid;
    await auth2.signOut();
    await this.fs.doc('members/' + uid).set({ email, name: name || email, role, active: true });
    return uid;
  }
  async updateMember(uid, patch) {
    await this.fs.doc('members/' + uid).set(patch, { merge: true });
  }
  async changePassword(oldPass, newPass) {
    const u = this.auth.currentUser;
    const cred = firebase.auth.EmailAuthProvider.credential(u.email, oldPass);
    await u.reauthenticateWithCredential(cred);
    await u.updatePassword(newPass);
  }
  subscribe(isAdmin, onData, onError) {
    this.stop();
    const data = {};
    const want = COLLECTIONS.concat(isAdmin ? ['members'] : []);
    let ready = 0;
    const done = new Set();
    want.forEach(col => {
      this.unsubs.push(this.fs.collection(col).onSnapshot({ includeMetadataChanges: false }, snap => {
        data[col] = snap.docs.map(d => (col === 'members' ? { uid: d.id, ...d.data() } : { ...d.data(), id: d.id }));
        if (!done.has(col)) { done.add(col); ready++; }
        onData(col, data[col], ready === want.length);
      }, onError));
    });
    this.unsubs.push(this.fs.doc('meta/company').onSnapshot(d => onData('meta', d.exists ? d.data() : {}, ready === want.length), onError));
    // سجل العمليات للمدير فقط (آخر LOG_KEEP عملية). خطأ القراءة لا يوقف البرنامج (مثلاً قواعد الأمان القديمة)
    if (isAdmin) {
      this.unsubs.push(this.fs.collection('logs').orderBy('at', 'desc').limit(LOG_KEEP).onSnapshot(snap => {
        onData('logs', snap.docs.map(d => ({ ...d.data(), id: d.id })), false);
        if (snap.size >= LOG_KEEP) this.pruneLogs();
      }, e => onData('logsError', e.message || String(e), false)));
    }
  }
  // حذف ما هو أقدم من آخر LOG_KEEP عملية (يقوم به جهاز المدير بعد ثوانٍ من آخر تغيير)
  pruneLogs() {
    clearTimeout(this._pruneT);
    this._pruneT = setTimeout(() => this._prune(), 3000);
  }
  async _prune() {
    if (!navigator.onLine) return;
    try {
      const keep = await this.fs.collection('logs').orderBy('at', 'desc').limit(LOG_KEEP).get();
      if (keep.size < LOG_KEEP) return;
      const old = await this.fs.collection('logs').orderBy('at', 'desc').startAfter(keep.docs[keep.docs.length - 1]).limit(400).get();
      if (old.empty) return;
      const b = this.fs.batch();
      old.docs.forEach(d => b.delete(d.ref));
      await b.commit();
    } catch (e) { console.warn('prune logs failed', e); }
  }
  // يُكتب منفصلاً حتى لا يمنع فشلُه حفظَ العملية نفسها
  async log(rec) {
    try {
      const p = this.fs.doc('logs/' + rec.id).set(JSON.parse(JSON.stringify(rec)));
      if (!navigator.onLine) { p.catch(() => {}); return; }
      await p;
    } catch (e) { console.warn('log failed', e); }
  }
  stop() {
    this.unsubs.forEach(u => u());
    this.unsubs = [];
  }
  // ops: [{op:'set', col, rec}] أو [{op:'del', col, id}] — تُنفّذ معاً أو لا تُنفّذ
  async commit(ops) {
    const b = this.fs.batch();
    ops.forEach(o => {
      if (o.op === 'set') b.set(this.fs.doc(o.col + '/' + o.rec.id), JSON.parse(JSON.stringify(o.rec)));
      else if (o.op === 'del') b.delete(this.fs.doc(o.col + '/' + o.id));
      else if (o.op === 'meta') b.set(this.fs.doc('meta/company'), o.patch, { merge: true });
    });
    // لا ننتظر الخادم عند انقطاع الإنترنت: الكتابة تُحفظ محلياً وتُرسل لاحقاً
    const p = b.commit();
    if (!navigator.onLine) { p.catch(() => {}); return; }
    await p;
  }
}

/* ===================== تجريبي على الجهاز ===================== */
const LOCAL_KEY = 'khordalite_local_v2';
async function sha(text) {
  const data = new TextEncoder().encode('khordalite:' + text);
  if (window.crypto && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 5381;
  for (const b of data) h = ((h << 5) + h + b) >>> 0;
  return 'x' + h.toString(16);
}

class LocalStore {
  constructor() {
    this.mode = 'local';
    this.listeners = [];
    this.authCb = null;
    try { this.db = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null'); } catch (e) { this.db = null; }
    if (!this.db) this.db = { meta: null, members: [] };
    COLLECTIONS.forEach(c => { this.db[c] = this.db[c] || []; });
    this.db.logs = this.db.logs || [];
  }
  async log(rec) {
    const i = this.db.logs.findIndex(x => x.id === rec.id);
    const r = JSON.parse(JSON.stringify(rec));
    if (i >= 0) this.db.logs[i] = r; else this.db.logs.push(r);
    this.db.logs.sort((x, y) => (x.at || '').localeCompare(y.at || ''));
    if (this.db.logs.length > LOG_KEEP) this.db.logs = this.db.logs.slice(-LOG_KEEP);
    this.persist();
    this.emit('logs');
  }
  persist() { localStorage.setItem(LOCAL_KEY, JSON.stringify(this.db)); }
  currentMember() {
    const uid = localStorage.getItem(LOCAL_KEY + '_session');
    const m = this.db.members.find(x => x.uid === uid);
    return m ? { ...m } : null;
  }
  onAuth(cb) {
    this.authCb = cb;
    setTimeout(() => cb(this.currentMember()), 0);
  }
  async companyExists() { return !!this.db.meta; }
  async signIn(email, password) {
    const m = this.db.members.find(x => x.email.toLowerCase() === email.trim().toLowerCase());
    if (!m || m.pass !== await sha(password)) { const e = new Error('بيانات الدخول غير صحيحة'); e.code = 'auth/wrong-password'; throw e; }
    localStorage.setItem(LOCAL_KEY + '_session', m.uid);
    this.authCb && this.authCb(this.currentMember());
  }
  async signOut() {
    localStorage.removeItem(LOCAL_KEY + '_session');
    this.authCb && this.authCb(null);
  }
  async createCompany(name, email, password, displayName) {
    const uid = rid('U');
    this.db.members.push({ uid, email: email.trim(), name: displayName || email, role: 'admin', active: true, pass: await sha(password) });
    this.db.meta = { name, createdAt: new Date().toISOString(), owner: uid, settings: {} };
    this.db.warehouses.push({ id: 'WH-MAIN', name: 'المخزن الرئيسي' });
    this.db.cashboxes.push({ id: 'CB-MAIN', name: 'الخزنة', opening: 0 });
    this.persist();
    localStorage.setItem(LOCAL_KEY + '_session', uid);
    this.authCb && this.authCb(this.currentMember());
  }
  async addMember(email, password, role, name) {
    if (this.db.members.some(m => m.email.toLowerCase() === email.toLowerCase())) throw new Error('البريد مستخدم بالفعل');
    const uid = rid('U');
    this.db.members.push({ uid, email, name: name || email, role, active: true, pass: await sha(password) });
    this.persist();
    this.emit('members');
    return uid;
  }
  async updateMember(uid, patch) {
    const m = this.db.members.find(x => x.uid === uid);
    if (m) Object.assign(m, patch);
    this.persist();
    this.emit('members');
  }
  async changePassword(oldPass, newPass) {
    const m = this.db.members.find(x => x.uid === localStorage.getItem(LOCAL_KEY + '_session'));
    if (!m || m.pass !== await sha(oldPass)) throw new Error('كلمة المرور الحالية غير صحيحة');
    m.pass = await sha(newPass);
    this.persist();
  }
  subscribe(isAdmin, onData) {
    this.onData = onData;
    this.isAdmin = isAdmin;
    COLLECTIONS.forEach(c => onData(c, this.db[c].map(r => ({ ...r })), false));
    if (isAdmin) onData('members', this.db.members.map(({ pass, ...m }) => m), false);
    if (isAdmin) onData('logs', this.db.logs.map(r => ({ ...r })), false);
    onData('meta', { ...(this.db.meta || {}) }, true);
  }
  emit(col) {
    if (!this.onData) return;
    if (col === 'members') { if (this.isAdmin) this.onData('members', this.db.members.map(({ pass, ...m }) => m), true); return; }
    if (col === 'meta') return this.onData('meta', { ...this.db.meta }, true);
    if (col === 'logs') { if (this.isAdmin) this.onData('logs', this.db.logs.map(r => ({ ...r })), true); return; }
    this.onData(col, this.db[col].map(r => ({ ...r })), true);
  }
  stop() { this.onData = null; }
  async commit(ops) {
    const touched = new Set();
    ops.forEach(o => {
      if (o.op === 'set') {
        const list = this.db[o.col];
        const i = list.findIndex(x => x.id === o.rec.id);
        const rec = JSON.parse(JSON.stringify(o.rec));
        if (i >= 0) list[i] = rec; else list.push(rec);
        touched.add(o.col);
      } else if (o.op === 'del') {
        this.db[o.col] = this.db[o.col].filter(x => x.id !== o.id);
        touched.add(o.col);
      } else if (o.op === 'meta') {
        this.db.meta = Object.assign(this.db.meta || {}, o.patch);
        touched.add('meta');
      }
    });
    this.persist();
    touched.forEach(c => this.emit(c));
  }
  // للنسخ الاحتياطي في الوضع التجريبي
  replaceAll(dump) {
    COLLECTIONS.forEach(c => { this.db[c] = Array.isArray(dump[c]) ? dump[c] : []; });
    if (dump.meta) this.db.meta = dump.meta;
    this.persist();
    COLLECTIONS.concat(['meta']).forEach(c => this.emit(c));
  }
}

function createStore() {
  const cfg = readFbConfig();
  const s = cfg && window.firebase ? new FirebaseStore(cfg) : new LocalStore();
  // يمنع Alpine من تغليف كائنات Firebase في Proxy (يكسر التعرّف الداخلي على الكائنات)
  Object.defineProperty(s, '__v_skip', { value: true });
  return s;
}

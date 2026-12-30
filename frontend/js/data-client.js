import { supabase } from './supabase-client.js';

const pathOf = (base, parts) => [base?.path, ...parts].filter(Boolean).join('/');
const reference = (kind, path) => ({ kind, path, id: path.split('/').at(-1) });
export function collection(base, ...parts) { return reference('collection', pathOf(base, parts)); }
export function doc(base, ...parts) {
  if (base?.kind === 'collection' && !parts.length) parts = [crypto.randomUUID()];
  return reference('doc', pathOf(base, parts));
}
export const where = (field, op, value) => ({ kind: 'where', field, op, value });
export const orderBy = (field, direction = 'asc') => ({ kind: 'order', field, direction });
export const limit = count => ({ kind: 'limit', count });
export const startAfter = snapshot => ({ kind: 'after', snapshot });
export const query = (base, ...constraints) => ({ ...base, constraints: [...(base.constraints || []), ...constraints] });
const field = (data, key) => key.split('.').reduce((v, k) => v?.[k], data);
function snapshot(ref, data) {
  return { id: ref.id, ref, exists: () => data !== undefined, data: () => data, get: key => field(data, key) };
}
function unwrap(result) { if (result.error) throw new Error(result.error.message); return result.data; }
export async function getDoc(ref) {
  const split = ref.path.lastIndexOf('/');
  const rows = unwrap(await supabase.from('lumina_documents').select('data').eq('collection_path', ref.path.slice(0, split)).eq('document_id', ref.id).maybeSingle());
  return snapshot(ref, rows?.data);
}
function matches(data, c) {
  const a = field(data, c.field), b = c.value;
  switch (c.op) {
    case '==': return JSON.stringify(a) === JSON.stringify(b);
    case '!=': return a !== undefined && JSON.stringify(a) !== JSON.stringify(b);
    case '<': return a < b; case '<=': return a <= b;
    case '>': return a > b; case '>=': return a >= b;
    case 'in': return b.includes(a);
    case 'array-contains': return Array.isArray(a) && a.some(v => JSON.stringify(v) === JSON.stringify(b));
    case 'array-contains-any': return Array.isArray(a) && a.some(v => b.includes(v));
    case 'not-in': return a !== undefined && !b.includes(a);
    default: throw new Error('Unsupported query operator');
  }
}
export async function getDocs(base) {
  const constraints = base.constraints || [], rows = [];
  const filters = constraints.filter(c => c.kind === 'where');
  // Fetch only visible rows, in stable pages, then apply the requested ordering.
  for (let offset = 0; ; offset += 1000) {
    const page = unwrap(await supabase.from('lumina_documents').select('document_id,data').eq('collection_path', base.path).order('document_id').range(offset, offset + 999));
    rows.push(...page); if (page.length < 1000) break;
  }
  let docs = rows.filter(r => filters.every(c => matches(r.data, c))).map(r => snapshot(reference('doc', base.path + '/' + r.document_id), r.data));
  const orders = constraints.filter(c => c.kind === 'order');
  if (orders.length) docs = docs.filter(d => orders.every(c => field(d.data(), c.field) !== undefined)).sort((a,b) => {
    for (const c of orders) {
      const x = field(a.data(), c.field), y = field(b.data(), c.field);
      if (x !== y) return (x < y ? -1 : 1) * (c.direction === 'desc' ? -1 : 1);
    }
    return a.id.localeCompare(b.id);
  });
  const after = constraints.find(c => c.kind === 'after');
  if (after) { const i = docs.findIndex(d => d.id === after.snapshot.id); if (i >= 0) docs = docs.slice(i + 1); }
  const cap = constraints.find(c => c.kind === 'limit'); if (cap) docs = docs.slice(0, cap.count);
  return { docs, size: docs.length, empty: !docs.length, forEach: fn => docs.forEach(fn), docChanges: () => docs.map(d => ({ type: 'added', doc: d })) };
}
function operation(ref, mode, data) {
  const i = ref.path.lastIndexOf('/');
  return { path: ref.path.slice(0,i), id: ref.id, mode, data };
}
async function commit(ops) { if (ops.length) unwrap(await supabase.rpc('lumina_write_batch', { ops })); }
export const setDoc = (r, d, o = {}) => commit([operation(r, o.merge ? 'merge' : 'set', d)]);
export const updateDoc = (r, d) => commit([operation(r, 'update', d)]);
export const deleteDoc = r => commit([operation(r, 'delete')]);
export async function addDoc(c, d) { const r = doc(c); await commit([operation(r, 'create', d)]); return r; }
export function writeBatch() {
  const ops = [];
  return { set(r,d,o = {}) { ops.push(operation(r,o.merge ? 'merge' : 'set',d)); },
    update(r,d) { ops.push(operation(r,'update',d)); }, delete(r) { ops.push(operation(r,'delete')); },
    commit: () => commit(ops) };
}
export const serverTimestamp = () => ({ __lumina_op: 'timestamp' });
export const increment = value => ({ __lumina_op: 'increment', value });
export const arrayUnion = (...values) => ({ __lumina_op: 'arrayUnion', value: values });
export class Timestamp {
  constructor(seconds, nanoseconds = 0) { this.seconds = seconds; this.nanoseconds = nanoseconds; }
  toDate() { return new Date(this.seconds * 1000 + this.nanoseconds / 1e6); }
  static fromDate(d) { const ms = d.getTime(); return new Timestamp(Math.floor(ms/1000), (ms % 1000)*1e6); }
  static now() { return Timestamp.fromDate(new Date()); }
}
export async function getCountFromServer(q) { const s = await getDocs(q); return { data: () => ({ count: s.size }) }; }
export function onSnapshot(ref, next, error) {
  let active = true, timer, previous = new Map(), running = false, pending = false;
  async function refresh() {
    if (!active) return;
    if (running) { pending = true; return; }
    running = true;
    try {
      const s = ref.kind === 'doc' ? await getDoc(ref) : await getDocs(ref);
      if (!active) return;
      if (ref.kind !== 'doc') {
        const current = new Map(s.docs.map(d => [d.id, d]));
        const changes = [];
        for (const d of s.docs) {
          const old = previous.get(d.id);
          if (!old || JSON.stringify(old.data()) !== JSON.stringify(d.data())) changes.push({ type: old ? 'modified' : 'added', doc: d });
        }
        for (const [id,d] of previous) if (!current.has(id)) changes.push({ type: 'removed', doc: d });
        previous = current; s.docChanges = () => changes;
      }
      next(s);
    } catch (e) { error?.(e); }
    finally { running = false; if (pending) { pending = false; refresh(); } }
  }
  const channel = supabase.channel('lumina-' + crypto.randomUUID()).on('postgres_changes',
    { event: '*', schema: 'public', table: 'lumina_documents' }, () => {
      clearTimeout(timer); timer = setTimeout(refresh, 80);
    }).subscribe();
  refresh();
  return () => { active = false; clearTimeout(timer); supabase.removeChannel(channel); };
}

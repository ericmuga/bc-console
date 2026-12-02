/**
 * models/DispatchPrepackModel.js
 *
 * Pack sizes (from BC table MOQ) and numbered prepacks.
 *
 * A prepack is an extra assembler job: packs of one item are made up ahead of the orders
 * (main or mini pack size from BC), each with its own number and QR label. While assembling
 * an order line the assembler scans prepacks; their sizes fill the assembled pieces, and each
 * prepack is marked used against that order line, so every pack can be traced to its order.
 */
import { randomUUID } from 'crypto';
import { db, sql } from '../db/pool.js';
import { bcDb, bcSql } from '../db/bcPool.js';
import { bcTable, ALL_COMPANIES } from '../services/bcTables.js';
import { ensurePrepackSchema } from '../db/dispatchPrepacks.js';
import { packSize, validatePrepacks } from '../../../shared/dispatchPacks.mjs';
import logger from '../services/logger.js';

const isWeightUom = (uom) => ['KG', 'KGS', 'KILOGRAM', 'KILOGRAMS', 'KILO', 'G', 'GRAM', 'GRAMS'].includes(String(uom || '').trim().toUpperCase());
const company = (c) => {
  const v = String(c || 'FCL').trim().toUpperCase();
  if (!ALL_COMPANIES.includes(v)) throw new Error(`Unknown company ${v}`);
  return v;
};

// ── BC pack setup (MOQ table) ────────────────────────────────────────────────
const CACHE_MS = 5 * 60 * 1000;
const cache = new Map(); // company -> { at, rows: Map(itemNo -> setup) }

/** Pack setup of every configured item (Main Pack Size > 0) in a company, cached 5 minutes. */
export async function packSetups(companyId, { fresh = false } = {}) {
  const c = company(companyId);
  const hit = cache.get(c);
  if (hit && !fresh && Date.now() - hit.at < CACHE_MS) return hit.rows;
  const pool = await bcDb.getPool();
  const res = await pool.request().query(`
    SELECT m.[Item No] ItemNo, m.[MOQ] Moq, m.[Main Pack Size] MainPackSize, m.[Mini Pack Size] MiniPackSize,
           m.[Allow Loose Pieces] AllowLoose, m.[Category] Category, i.[Description] Description,
           i.[Sales Unit of Measure] SalesUom
    FROM ${bcTable(c, 'MOQ', { ext: true })} m
    LEFT JOIN ${bcTable(c, 'Item')} i ON i.[No_]=m.[Item No]
    WHERE m.[Main Pack Size] > 0`);
  const rows = new Map(res.recordset.map((r) => [r.ItemNo, { ...r, AllowLoose: !!r.AllowLoose }]));
  cache.set(c, { at: Date.now(), rows });
  return rows;
}

/** Same as packSetups but never throws (BC not yet on the pack-size version → no pack items). */
export async function packSetupsSafe(companyId) {
  try { return await packSetups(companyId); } catch (e) {
    logger.warn('dispatch packs: BC pack setup not available', { company: companyId, error: e.message });
    return new Map();
  }
}

/** The pack setup for an order line, or null (not a pack item, or a weight line). */
export function lineSetup(setups, itemNo, uom) {
  const s = setups.get(String(itemNo || ''));
  if (!s || isWeightUom(uom)) return null;
  if (s.SalesUom && uom && String(s.SalesUom).toUpperCase() !== String(uom).toUpperCase()) return null;
  return s;
}

export async function listPackItems(companyId) {
  return [...(await packSetups(companyId, { fresh: true })).values()]
    .sort((a, b) => String(a.Category || '').localeCompare(String(b.Category || '')) || String(a.ItemNo).localeCompare(String(b.ItemNo)));
}

// ── Prepacks ─────────────────────────────────────────────────────────────────
async function chillerFor(pool, c, itemNo) {
  const r = await pool.request().input('co', sql.NVarChar(10), c).input('item', sql.NVarChar(30), itemNo).query(`
    SELECT COALESCE((SELECT TOP 1 Chiller FROM dbo.DispatchItemRule WHERE Company=@co AND ItemNo=@item),
                    (SELECT TOP 1 Chiller FROM dbo.DispatchItemChiller WHERE ItemNo=@item)) Chiller`);
  return r.recordset[0]?.Chiller || null;
}

/** Creates `count` numbered prepacks of one item and pack type. */
export async function createPrepacks(body = {}, user = {}) {
  await ensurePrepackSchema();
  const c = company(body.company);
  const itemNo = String(body.itemNo || '').trim();
  const packType = String(body.packType || '').toLowerCase();
  const count = Number(body.count);
  const batch = String(body.batchNo || '').trim().toUpperCase();
  if (!itemNo) throw new Error('Select an item');
  if (!['main', 'mini'].includes(packType)) throw new Error('Select the main or mini pack');
  if (!Number.isInteger(count) || count < 1 || count > 200) throw new Error('Enter between 1 and 200 packs');
  if (batch && !/^[A-Z0-9]{4,5}$/.test(batch)) throw new Error('Batch number must contain 4 or 5 letters or digits');
  const setup = (await packSetups(c, { fresh: true })).get(itemNo);
  if (!setup) throw new Error(`Item ${itemNo} has no pack sizes in BC (MOQ and Pack Sizes)`);
  const size = packSize(setup, packType);
  if (!size) throw new Error(`Item ${itemNo} has no ${packType} pack size`);

  const pool = await db.getPool();
  const session = await currentSession(user);
  if (!session) throw new Error('Start a prepacking session before making prepacks');
  const chiller = await chillerFor(pool, c, itemNo);
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const created = [];
    for (let i = 0; i < count; i++) {
      const r = await new sql.Request(tx)
        .input('token', sql.NVarChar(64), randomUUID().replace(/-/g, ''))
        .input('co', sql.NVarChar(10), c).input('item', sql.NVarChar(30), itemNo)
        .input('desc', sql.NVarChar(250), String(setup.Description || '').slice(0, 250))
        .input('type', sql.NVarChar(10), packType).input('size', sql.Int, size)
        .input('batch', sql.NVarChar(5), batch || null).input('ch', sql.NVarChar(50), chiller)
        .input('uid', sql.NVarChar(100), String(user.userId || '')).input('un', sql.NVarChar(200), user.userName || '')
        .input('sid', sql.UniqueIdentifier, session.SessionId)
        .query(`DECLARE @n INT = NEXT VALUE FOR dbo.DispatchPrepackSeq;
          INSERT dbo.DispatchPrepack(PrepackNo,QrToken,Company,ItemNo,Description,PackType,PackSize,BatchNo,Chiller,CreatedByUserId,CreatedByName,SessionId)
          OUTPUT inserted.*
          VALUES (CONCAT('PP', RIGHT(CONCAT('0000000', @n), 7)),@token,@co,@item,@desc,@type,@size,@batch,@ch,@uid,@un,@sid)`);
      created.push(r.recordset[0]);
    }
    await tx.commit();
    return created;
  } catch (e) { try { await tx.rollback(); } catch { /* rolled back */ } throw e; }
}

export async function listPrepacks({ company: c, itemNo, status = 'available', limit = 300 } = {}) {
  await ensurePrepackSchema();
  const pool = await db.getPool();
  const r = pool.request().input('limit', sql.Int, Math.min(Math.max(Number(limit) || 300, 1), 1000));
  const where = [];
  if (c) { r.input('co', sql.NVarChar(10), company(c)); where.push('Company=@co'); }
  if (itemNo) { r.input('item', sql.NVarChar(30), String(itemNo)); where.push('ItemNo=@item'); }
  if (status && status !== 'all') { r.input('st', sql.NVarChar(20), String(status)); where.push('Status=@st'); }
  const res = await r.query(`SELECT TOP (@limit) p.*,o.CustomerNo,o.CustomerName,l.Part,l.OrderQty LineOrderQty,l.Uom LineUom
    FROM dbo.DispatchPrepack p LEFT JOIN dbo.DispatchOrder o ON o.DispatchOrderId=p.DispatchOrderId
    LEFT JOIN dbo.DispatchOrderLine l ON l.LineId=p.LineId
    ${where.length ? 'WHERE ' + where.map((w) => 'p.' + w).join(' AND ') : ''} ORDER BY p.CreatedAt DESC, p.PrepackNo DESC`);
  return res.recordset;
}

/** Stock of available prepacks per item and pack size. */
export async function prepackStock(companyId) {
  await ensurePrepackSchema();
  const pool = await db.getPool();
  const r = await pool.request().input('co', sql.NVarChar(10), company(companyId)).query(`
    SELECT p.ItemNo, MAX(p.Description) Description, p.PackType, p.PackSize, COUNT(*) Packs, SUM(p.PackSize) Pieces,
      MAX(u.KgPerUom) KgPerPiece, CAST(SUM(p.PackSize*u.KgPerUom) AS decimal(18,3)) Kg
    FROM dbo.DispatchPrepack p
    -- Weight: the BC piece unit's KG conversion (never the KG unit itself); NULL when BC has none.
    OUTER APPLY (SELECT TOP 1 x.KgPerUom FROM dbo.DispatchItemUom x
      WHERE x.Company=p.Company AND x.ItemNo=p.ItemNo AND x.KgPerUom>0 AND x.Uom IN ('PC','PCS','PIECE','PIECES')
      ORDER BY CASE x.Uom WHEN 'PC' THEN 0 WHEN 'PCS' THEN 1 ELSE 2 END) u
    WHERE p.Company=@co AND p.Status='available'
    GROUP BY p.ItemNo, p.PackType, p.PackSize ORDER BY p.ItemNo, p.PackSize DESC`);
  return r.recordset;
}

/** Finds a prepack by its number or QR token (what the scanner reads). */
export async function findPrepack(scanned, request = null) {
  await ensurePrepackSchema();
  const v = String(scanned || '').trim();
  if (!v) throw new Error('Scan or enter a prepack number');
  const req = request || (await db.getPool()).request();
  const r = await req.input('v', sql.NVarChar(64), v.toUpperCase()).input('t', sql.NVarChar(64), v)
    .query('SELECT * FROM dbo.DispatchPrepack WHERE PrepackNo=@v OR QrToken=@t');
  return r.recordset[0] || null;
}

/** Scan check for the assembly screen: the prepack must fit the given line. */
export async function lookupForLine(scanned, lineId, others = []) {
  const p = await findPrepack(scanned);
  if (!p) throw new Error(`Prepack ${scanned} not found`);
  const pool = await db.getPool();
  const line = (await pool.request().input('lid', sql.UniqueIdentifier, lineId).query(`
    SELECT l.LineId,l.ItemNo,l.OrderQty,o.Company FROM dbo.DispatchOrderLine l JOIN dbo.DispatchOrder o ON o.DispatchOrderId=l.DispatchOrderId
    WHERE l.LineId=@lid`)).recordset[0];
  if (!line) throw new Error('Order line not found');
  // Prepacks already scanned on the screen count toward the ordered quantity (no over-packing).
  const already = [];
  for (const no of [...new Set((others || []).map((n) => String(n || '').trim()).filter(Boolean))]) {
    const o = await findPrepack(no);
    if (o && o.PrepackId !== p.PrepackId) already.push(o);
  }
  validatePrepacks(line, [...already, p], Number.MAX_SAFE_INTEGER);
  return p;
}

export async function voidPrepack(prepackId, reason, user = {}) {
  return (await voidPrepacks({ ids: [prepackId], reason }, user)).voided[0];
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Voids one or more prepacks (by id, number or scanned QR) in one transaction.
 * The serial is cancelled for good (numbers come from a sequence and are never reused)
 * and the pieces drop out of prepack stock, so they are loose again and can be prepacked.
 * Only available prepacks can be voided; a used one must first be removed from its order line.
 */
export async function voidPrepacks({ ids = [], nos = [], reason } = {}, user = {}) {
  await ensurePrepackSchema();
  const why = String(reason || '').trim();
  if (!why) throw new Error('Enter a reason for voiding the prepack');
  const keys = [...(ids || []), ...(nos || [])].map((v) => String(v || '').trim()).filter(Boolean);
  if (!keys.length) throw new Error('Select or scan the prepacks to void');
  if (keys.length > 500) throw new Error('Void at most 500 prepacks at a time');
  const pool = await db.getPool();
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const found = new Map();
    for (const k of keys) {
      const r = new sql.Request(tx);
      const q = GUID.test(k)
        ? r.input('id', sql.UniqueIdentifier, k).query('SELECT * FROM dbo.DispatchPrepack WITH (UPDLOCK,HOLDLOCK) WHERE PrepackId=@id')
        : r.input('v', sql.NVarChar(64), k.toUpperCase()).input('t', sql.NVarChar(64), k)
          .query('SELECT * FROM dbo.DispatchPrepack WITH (UPDLOCK,HOLDLOCK) WHERE PrepackNo=@v OR QrToken=@t');
      const p = (await q).recordset[0];
      if (!p) throw new Error(`Prepack ${k} not found`);
      if (p.Status === 'void') throw new Error(`Prepack ${p.PrepackNo} is already void`);
      if (p.Status === 'used') throw new Error(`Prepack ${p.PrepackNo} is used on order ${p.OrderNo || ''} — remove it from that order line in assembly first`.replace(/  +/g, ' '));
      found.set(String(p.PrepackId).toLowerCase(), p);
    }
    const voided = [];
    const un = user.userName || String(user.userId || '');
    for (const p of found.values()) {
      const r = await new sql.Request(tx).input('id', sql.UniqueIdentifier, p.PrepackId)
        .input('why', sql.NVarChar(200), why.slice(0, 200)).input('un', sql.NVarChar(200), un)
        .query(`UPDATE dbo.DispatchPrepack SET Status='void',VoidReason=@why,VoidedByName=@un,VoidedAt=GETUTCDATE(),UpdatedAt=GETUTCDATE()
          OUTPUT inserted.* WHERE PrepackId=@id AND Status='available'`);
      if (!r.recordset.length) throw new Error(`Prepack ${p.PrepackNo} changed while voiding — try again`);
      voided.push(r.recordset[0]);
      await new sql.Request(tx).input('id', sql.NVarChar(100), String(p.PrepackId))
        .input('uid', sql.NVarChar(100), String(user.userId || '')).input('un', sql.NVarChar(200), un)
        .input('details', sql.NVarChar(sql.MAX), JSON.stringify({ prepackNo: p.PrepackNo, company: p.Company, itemNo: p.ItemNo,
          packType: p.PackType, packSize: p.PackSize, batchNo: p.BatchNo, reason: why }))
        .query("INSERT dbo.DispatchActionAudit(Action,EntityId,UserId,UserName,Details) VALUES('prepack-void',@id,@uid,@un,@details)");
    }
    await tx.commit();
    // Pieces returned to loose stock for prepacking, per item.
    const released = new Map();
    for (const p of voided) {
      const k = `${p.Company}|${p.ItemNo}`;
      const e = released.get(k) || { Company: p.Company, ItemNo: p.ItemNo, Description: p.Description, Packs: 0, Pieces: 0 };
      e.Packs += 1; e.Pieces += Number(p.PackSize) || 0; released.set(k, e);
    }
    return { voided, released: [...released.values()] };
  } catch (e) { try { await tx.rollback(); } catch { /* rolled back */ } throw e; }
}

/**
 * Inside the assembly transaction: links the scanned prepacks to the order line.
 * Prepacks previously on the line but no longer scanned go back to available.
 * Returns the pieces in the prepacks.
 */
export async function applyLinePrepacks(tx, { line, company: c, orderNo, dispatchOrderId, prepackNos, pieces, user }) {
  await ensurePrepackSchema();
  const req = () => new sql.Request(tx);
  const wanted = [...new Set((prepackNos || []).map((n) => String(n || '').trim()).filter(Boolean))];
  if (wanted.length !== (prepackNos || []).filter((n) => String(n || '').trim()).length) throw new Error('A prepack is scanned twice');
  const found = [];
  for (const no of wanted) {
    const r = await req().input('v', sql.NVarChar(64), no.toUpperCase()).input('t', sql.NVarChar(64), no)
      .query('SELECT * FROM dbo.DispatchPrepack WITH (UPDLOCK,HOLDLOCK) WHERE PrepackNo=@v OR QrToken=@t');
    if (!r.recordset[0]) throw new Error(`Prepack ${no} not found`);
    found.push(r.recordset[0]);
  }
  const total = validatePrepacks({ ...line, Company: c }, found, pieces);
  const ids = found.map((p) => p.PrepackId);
  const release = req().input('lid', sql.UniqueIdentifier, line.LineId);
  const keep = ids.map((id, i) => { release.input(`k${i}`, sql.UniqueIdentifier, id); return `@k${i}`; });
  const removed = (await release.query(`UPDATE dbo.DispatchPrepack SET Status='available',DispatchOrderId=NULL,LineId=NULL,OrderNo=NULL,
      UsedByUserId=NULL,UsedByName=NULL,UsedAt=NULL,UpdatedAt=GETUTCDATE()
    OUTPUT deleted.PrepackId,deleted.PrepackNo,deleted.PackSize
    WHERE LineId=@lid AND Status='used' ${keep.length ? `AND PrepackId NOT IN (${keep.join(',')})` : ''}`)).recordset;
  const where = { dispatchOrderId, lineId: line.LineId, orderNo, itemNo: line.ItemNo, part: line.Part };
  for (const p of removed) await logPrepackEvent(tx, 'prepack-remove', p, where, user);
  for (const p of found) {
    if (p.Status === 'used') continue; // already on this line
    await logPrepackEvent(tx, 'prepack-apply', p, where, user);
    await req().input('id', sql.UniqueIdentifier, p.PrepackId).input('oid', sql.UniqueIdentifier, dispatchOrderId)
      .input('lid', sql.UniqueIdentifier, line.LineId).input('no', sql.NVarChar(40), orderNo || null)
      .input('uid', sql.NVarChar(100), String(user.userId || '')).input('un', sql.NVarChar(200), user.userName || '')
      .query(`UPDATE dbo.DispatchPrepack SET Status='used',DispatchOrderId=@oid,LineId=@lid,OrderNo=@no,UsedByUserId=@uid,
          UsedByName=@un,UsedAt=GETUTCDATE(),UpdatedAt=GETUTCDATE() WHERE PrepackId=@id AND Status='available'`);
  }
  return total;
}

/** Prepacks used on the lines of an order, grouped by LineId. */
export async function prepacksByLine(dispatchOrderId) {
  await ensurePrepackSchema();
  const pool = await db.getPool();
  const r = await pool.request().input('id', sql.UniqueIdentifier, dispatchOrderId).query(`
    SELECT PrepackId,PrepackNo,LineId,ItemNo,PackType,PackSize,BatchNo FROM dbo.DispatchPrepack
    WHERE DispatchOrderId=@id AND Status='used' ORDER BY PrepackNo`);
  const map = new Map();
  for (const p of r.recordset) {
    const k = String(p.LineId).toLowerCase();
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(p);
  }
  return map;
}

/** Adds pack setup (stored at import, else live from BC) and used prepacks to assembly lines. */
export async function withPacks(order) {
  if (!order?.lines?.length) return order;
  try {
    await ensurePrepackSchema();
    const missing = order.lines.some((l) => l.MainPackSize == null);
    const setups = missing ? await packSetupsSafe(order.Company || 'FCL') : new Map();
    const used = await prepacksByLine(order.DispatchOrderId);
    for (const l of order.lines) {
      if (l.MainPackSize == null) {
        const s = lineSetup(setups, l.ItemNo, l.Uom);
        l.MainPackSize = s?.MainPackSize || 0;
        l.MiniPackSize = s?.MiniPackSize || 0;
        l.AllowLoose = s ? !!s.AllowLoose : null;
      }
      l.Prepacks = used.get(String(l.LineId).toLowerCase()) || [];
    }
  } catch (e) {
    logger.warn('dispatch packs: could not add pack details', { error: e.message });
  }
  return order;
}

export { isWeightUom };

// ── Prepacking sessions and labour productivity ──────────────────────────────

const SESSION_TOTALS = `
  SELECT s.SessionId,s.UserId,s.UserName,s.Company,s.StartedAt,s.EndedAt,
    DATEDIFF(SECOND,s.StartedAt,COALESCE(s.EndedAt,GETUTCDATE())) Seconds,
    COUNT(p.PrepackId) Packs, COALESCE(SUM(p.PackSize),0) Pieces,
    COALESCE(SUM(CASE WHEN p.Status='void' THEN 1 ELSE 0 END),0) VoidPacks,
    COALESCE(SUM(CASE WHEN p.Status='void' THEN p.PackSize END),0) VoidPieces,
    CAST(COALESCE(SUM(p.PackSize*u.KgPerUom),0) AS decimal(18,3)) Kg,
    CAST(COALESCE(SUM(CASE WHEN p.Status='void' THEN p.PackSize*u.KgPerUom END),0) AS decimal(18,3)) VoidKg
  FROM dbo.DispatchPrepackSession s LEFT JOIN dbo.DispatchPrepack p ON p.SessionId=s.SessionId
  OUTER APPLY (SELECT TOP 1 x.KgPerUom FROM dbo.DispatchItemUom x
    WHERE x.Company=p.Company AND x.ItemNo=p.ItemNo AND x.KgPerUom>0 AND x.Uom IN ('PC','PCS','PIECE','PIECES')
    ORDER BY CASE x.Uom WHEN 'PC' THEN 0 WHEN 'PCS' THEN 1 ELSE 2 END) u`;
const GROUP = 'GROUP BY s.SessionId,s.UserId,s.UserName,s.Company,s.StartedAt,s.EndedAt';

/** The user's open prepacking session with its running totals, or null. */
export async function currentSession(user = {}) {
  await ensurePrepackSchema();
  const r = await (await db.getPool()).request().input('uid', sql.NVarChar(100), String(user.userId || ''))
    .query(`${SESSION_TOTALS} WHERE s.UserId=@uid AND s.EndedAt IS NULL ${GROUP}`);
  return r.recordset[0] ? withRates(r.recordset[0]) : null;
}

export async function startSession(body = {}, user = {}) {
  await ensurePrepackSchema();
  if (!user.userId) throw new Error('Sign in to start a prepacking session');
  const open = await currentSession(user);
  if (open) return open;
  await (await db.getPool()).request().input('uid', sql.NVarChar(100), String(user.userId))
    .input('un', sql.NVarChar(200), user.userName || String(user.userId))
    .input('co', sql.NVarChar(10), body.company ? company(body.company) : null)
    .query('INSERT dbo.DispatchPrepackSession(UserId,UserName,Company) VALUES (@uid,@un,@co)');
  return currentSession(user);
}

export async function endSession(user = {}) {
  const open = await currentSession(user);
  if (!open) throw new Error('No prepacking session is open');
  const pool = await db.getPool();
  await pool.request().input('id', sql.UniqueIdentifier, open.SessionId)
    .query('UPDATE dbo.DispatchPrepackSession SET EndedAt=GETUTCDATE() WHERE SessionId=@id AND EndedAt IS NULL');
  const r = await pool.request().input('id', sql.UniqueIdentifier, open.SessionId)
    .query(`${SESSION_TOTALS} WHERE s.SessionId=@id ${GROUP}`);
  return withRates(r.recordset[0]);
}

/**
 * Labour productivity of prepacking between two dates (by session start).
 * Supervisors and admins see every worker; others see only their own sessions.
 * Rates count good packs (made minus voided) per hour in session.
 */
export async function prepackProductivity({ from, to, userId } = {}, user = {}) {
  await ensurePrepackSchema();
  const req = (await db.getPool()).request();
  const where = [];
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
  if (day(from)) { req.input('from', sql.Date, day(from)); where.push('s.StartedAt >= CAST(@from AS datetime2)'); }
  if (day(to)) { req.input('to', sql.Date, day(to)); where.push('s.StartedAt < DATEADD(DAY,1,CAST(@to AS datetime2))'); }
  const elevated = ['admin', 'dispatch-supervisor'].includes(user.role);
  const who = elevated ? userId : user.userId;
  if (who) { req.input('uid', sql.NVarChar(100), String(who)); where.push('s.UserId=@uid'); }
  const sessions = (await req.query(`${SESSION_TOTALS} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ${GROUP} ORDER BY s.StartedAt DESC`))
    .recordset.map(withRates);
  return { sessions, workers: summariseWorkers(sessions) };
}

export function summariseWorkers(sessions) {
  const byWorker = new Map();
  for (const s of sessions) {
    const w = byWorker.get(s.UserId) || { UserId: s.UserId, UserName: s.UserName, Sessions: 0, Seconds: 0, Packs: 0, Pieces: 0, VoidPacks: 0, VoidPieces: 0, Kg: 0, VoidKg: 0 };
    w.Sessions++;
    for (const k of ['Seconds', 'Packs', 'Pieces', 'VoidPacks', 'VoidPieces', 'Kg', 'VoidKg']) w[k] += Number(s[k]) || 0;
    byWorker.set(s.UserId, w);
  }
  return [...byWorker.values()].map(withRates).sort((a, b) => (b.PiecesPerHour ?? -1) - (a.PiecesPerHour ?? -1));
}

export function withRates(r) {
  const hours = Math.max(Number(r.Seconds) || 0, 0) / 3600;
  const goodPacks = (Number(r.Packs) || 0) - (Number(r.VoidPacks) || 0);
  const goodPieces = (Number(r.Pieces) || 0) - (Number(r.VoidPieces) || 0);
  const goodKg = Math.round(((Number(r.Kg) || 0) - (Number(r.VoidKg) || 0)) * 1000) / 1000;
  // Under a minute in session the hourly rate is meaningless.
  const rate = (n) => (hours >= 1 / 60 ? Math.round((n / hours) * 10) / 10 : null);
  return { ...r, Hours: Math.round(hours * 100) / 100, GoodPacks: goodPacks, GoodPieces: goodPieces, GoodKg: goodKg, PacksPerHour: rate(goodPacks), PiecesPerHour: rate(goodPieces), KgPerHour: rate(goodKg) };
}

// ── Prepack trace: where a prepack has been applied ──────────────────────────

/** Writes an apply/remove event for a prepack to the dispatch action audit (inside the assembly transaction). */
async function logPrepackEvent(tx, action, p, where, user = {}) {
  await new sql.Request(tx).input('a', sql.NVarChar(40), action).input('id', sql.NVarChar(100), String(p.PrepackId))
    .input('uid', sql.NVarChar(100), String(user.userId || '')).input('un', sql.NVarChar(200), user.userName || String(user.userId || ''))
    .input('details', sql.NVarChar(sql.MAX), JSON.stringify({ prepackNo: p.PrepackNo, packSize: p.PackSize, ...where }))
    .query('INSERT dbo.DispatchActionAudit(Action,EntityId,UserId,UserName,Details) VALUES(@a,@id,@uid,@un,@details)');
}

/**
 * Everything about one prepack: who made it (and in which session), the order line it
 * is on now with how that line was made up (prepacks + loose pieces), and its history of
 * being applied to / removed from order lines and voided.
 */
export async function tracePrepack(scanned) {
  const p = await findPrepack(scanned);
  if (!p) throw new Error(`Prepack ${scanned} not found`);
  const pool = await db.getPool();
  let line = null;
  if (p.LineId) {
    line = (await pool.request().input('lid', sql.UniqueIdentifier, p.LineId).query(`
      SELECT l.LineId,l.DispatchOrderId,l.ItemNo,l.Description,l.OrderQty,l.Uom,l.Part,o.OrderNo,o.DispatchNo,o.CustomerNo,o.CustomerName,
        o.Company,o.ShipmentDate,o.Status OrderStatus,a.AssembledQty,a.Pieces,a.BatchNo,a.AssembledByName,a.AssembledAt
      FROM dbo.DispatchOrderLine l JOIN dbo.DispatchOrder o ON o.DispatchOrderId=l.DispatchOrderId
      LEFT JOIN dbo.DispatchAssemblyLine a ON a.LineId=l.LineId WHERE l.LineId=@lid`)).recordset[0] || null;
    if (line) {
      line.Prepacks = (await pool.request().input('lid', sql.UniqueIdentifier, p.LineId).query(`
        SELECT PrepackNo,PackType,PackSize,BatchNo,UsedAt,UsedByName FROM dbo.DispatchPrepack
        WHERE LineId=@lid AND Status='used' ORDER BY PrepackNo`)).recordset;
      const inPrepacks = line.Prepacks.reduce((s, x) => s + (Number(x.PackSize) || 0), 0);
      line.PrepackPieces = inPrepacks;
      line.LoosePieces = line.Pieces == null ? null : Math.max(0, Number(line.Pieces) - inPrepacks);
    }
  }
  const audit = (await pool.request().input('id', sql.NVarChar(100), String(p.PrepackId)).query(`
    SELECT Action,UserName,Details,CreatedAt FROM dbo.DispatchActionAudit
    WHERE EntityId=@id AND Action IN ('prepack-apply','prepack-remove','prepack-void') ORDER BY CreatedAt,AuditId`)).recordset;
  const orderIds = [...new Set(audit.map((a) => { try { return JSON.parse(a.Details || '{}').dispatchOrderId; } catch { return null; } }).filter(Boolean))];
  const customers = new Map();
  if (orderIds.length) {
    const r = pool.request();
    const ps = orderIds.map((id, i) => { r.input(`o${i}`, sql.UniqueIdentifier, id); return `@o${i}`; });
    for (const o of (await r.query(`SELECT DispatchOrderId,CustomerNo,CustomerName FROM dbo.DispatchOrder WHERE DispatchOrderId IN (${ps.join(',')})`)).recordset)
      customers.set(String(o.DispatchOrderId).toLowerCase(), o);
  }
  const history = [{ Event: 'made', At: p.CreatedAt, By: p.CreatedByName, Note: `${p.PackType === 'mini' ? 'Mini' : 'Main'} pack of ${p.PackSize}${p.BatchNo ? ` · batch ${p.BatchNo}` : ''}${p.SessionId ? ' · in a prepacking session' : ''}` }];
  for (const a of audit) {
    let d = {}; try { d = JSON.parse(a.Details || '{}'); } catch { /* bad json */ }
    const c = customers.get(String(d.dispatchOrderId || '').toLowerCase());
    history.push({
      Event: { 'prepack-apply': 'applied', 'prepack-remove': 'removed', 'prepack-void': 'voided' }[a.Action],
      At: a.CreatedAt, By: a.UserName, OrderNo: d.orderNo || null, Part: d.part || null,
      CustomerName: c ? `${c.CustomerNo || ''} - ${c.CustomerName || ''}` : null, Note: d.reason || null,
    });
  }
  // Prepacks applied before this history was kept: show the current line as the application.
  if (p.Status === 'used' && !history.some((h) => h.Event === 'applied'))
    history.push({ Event: 'applied', At: p.UsedAt, By: p.UsedByName, OrderNo: p.OrderNo, Part: line?.Part || null,
      CustomerName: line ? `${line.CustomerNo || ''} - ${line.CustomerName || ''}` : null, Note: 'Recorded before prepack history was kept' });
  history.sort((a, b) => new Date(a.At || 0) - new Date(b.At || 0));
  return { prepack: p, line, history };
}

// ── Applied prepacks listing (prepack ↔ order line, with pieces and kg) ──────

/**
 * Prepacks currently applied to order lines, one row per prepack, with the order line,
 * customer and the kg the pieces weigh (BC piece unit's KG conversion). Filtered by the
 * date the prepack was applied, company, and a search on order / prepack / item / customer.
 */
export async function appliedPrepacks({ company: c, from, to, search } = {}) {
  await ensurePrepackSchema();
  const req = (await db.getPool()).request();
  const where = ["p.Status='used'"];
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
  if (c) { req.input('co', sql.NVarChar(10), company(c)); where.push('p.Company=@co'); }
  if (day(from)) { req.input('from', sql.Date, day(from)); where.push('p.UsedAt >= CAST(@from AS datetime2)'); }
  if (day(to)) { req.input('to', sql.Date, day(to)); where.push('p.UsedAt < DATEADD(DAY,1,CAST(@to AS datetime2))'); }
  const q = String(search || '').trim();
  if (q) {
    req.input('q', sql.NVarChar(100), `%${q.replace(/[[\]%_]/g, '[$&]')}%`);
    where.push('(p.PrepackNo LIKE @q OR p.OrderNo LIKE @q OR p.ItemNo LIKE @q OR o.CustomerName LIKE @q OR o.CustomerNo LIKE @q OR o.DispatchNo LIKE @q)');
  }
  const r = await req.query(`
    SELECT TOP (5000) p.PrepackId,p.PrepackNo,p.Company,p.ItemNo,p.Description,p.PackType,p.PackSize,p.BatchNo,p.UsedAt,p.UsedByName,
      p.LineId,p.DispatchOrderId,p.OrderNo,o.DispatchNo,o.CustomerNo,o.CustomerName,o.ShipmentDate,o.Status OrderStatus,
      l.Part,l.OrderQty,l.Uom,a.Pieces LinePieces,u.KgPerUom KgPerPiece,
      CAST(p.PackSize*u.KgPerUom AS decimal(18,3)) Kg
    FROM dbo.DispatchPrepack p
    JOIN dbo.DispatchOrderLine l ON l.LineId=p.LineId
    JOIN dbo.DispatchOrder o ON o.DispatchOrderId=l.DispatchOrderId
    LEFT JOIN dbo.DispatchAssemblyLine a ON a.LineId=l.LineId
    OUTER APPLY (SELECT TOP 1 x.KgPerUom FROM dbo.DispatchItemUom x
      WHERE x.Company=p.Company AND x.ItemNo=p.ItemNo AND x.KgPerUom>0 AND x.Uom<>'KG' AND x.Uom IN (l.Uom,'PC','PCS','PIECE','PIECES')
      ORDER BY CASE WHEN x.Uom=l.Uom THEN 0 ELSE 1 END) u
    WHERE ${where.join(' AND ')}
    ORDER BY p.OrderNo,l.Part,p.ItemNo,p.PrepackNo`);
  return r.recordset;
}

/**
 * Groups applied-prepack rows into order lines and orders, with prepack count, pieces and kg.
 * Loose pieces = assembled pieces on the line minus the pieces in its prepacks.
 */
export function groupApplied(rows = []) {
  const lines = new Map();
  for (const p of rows) {
    const k = String(p.LineId).toLowerCase();
    const l = lines.get(k) || { LineId: p.LineId, DispatchOrderId: p.DispatchOrderId, OrderNo: p.OrderNo, DispatchNo: p.DispatchNo,
      CustomerNo: p.CustomerNo, CustomerName: p.CustomerName, ShipmentDate: p.ShipmentDate, Part: p.Part, ItemNo: p.ItemNo,
      Description: p.Description, OrderQty: Number(p.OrderQty) || 0, Uom: p.Uom, LinePieces: p.LinePieces,
      Prepacks: 0, Pieces: 0, Kg: 0, KgKnown: true, PrepackNos: [] };
    l.Prepacks++; l.Pieces += Number(p.PackSize) || 0; l.PrepackNos.push(p.PrepackNo);
    if (p.Kg == null) l.KgKnown = false; else l.Kg += Number(p.Kg);
    lines.set(k, l);
  }
  const orders = new Map();
  for (const l of lines.values()) {
    l.Kg = l.KgKnown ? Math.round(l.Kg * 1000) / 1000 : null;
    l.Loose = l.LinePieces == null ? null : Math.max(0, Number(l.LinePieces) - l.Pieces);
    const k = String(l.DispatchOrderId).toLowerCase();
    const o = orders.get(k) || { DispatchOrderId: l.DispatchOrderId, OrderNo: l.OrderNo, DispatchNo: l.DispatchNo, CustomerNo: l.CustomerNo,
      CustomerName: l.CustomerName, ShipmentDate: l.ShipmentDate, Lines: 0, Prepacks: 0, Pieces: 0, Kg: 0, KgKnown: true, lines: [] };
    o.Lines++; o.Prepacks += l.Prepacks; o.Pieces += l.Pieces; o.lines.push(l);
    if (l.Kg == null) o.KgKnown = false; else o.Kg += l.Kg;
    orders.set(k, o);
  }
  const list = [...orders.values()].map((o) => ({ ...o, Kg: o.KgKnown ? Math.round(o.Kg * 1000) / 1000 : null }));
  const kgRows = rows.filter((p) => p.Kg != null);
  return {
    orders: list,
    totals: { Orders: list.length, Lines: lines.size, Prepacks: rows.length,
      Pieces: rows.reduce((s, p) => s + (Number(p.PackSize) || 0), 0),
      Kg: Math.round(kgRows.reduce((s, p) => s + Number(p.Kg), 0) * 1000) / 1000, KgMissing: rows.length - kgRows.length },
  };
}

export async function appliedPrepackReport(query = {}) {
  const prepacks = await appliedPrepacks(query);
  return { prepacks, ...groupApplied(prepacks) };
}

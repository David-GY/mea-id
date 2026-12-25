'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const epoch = '2025-02-03T04:05:06.000Z';
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [epoch])); }
  static now() { return Date.parse(epoch); }
}

function createTracker(dir, memberCount = 4) {
  const sheets = {};
  const properties = { ACCESS_TOKEN: 'fixture', TRACKER_SPREADSHEET_ID: 'local-tracker' };
  const metrics = { opens: 0, displayReads: 0, rawReads: 0, cellsRead: 0, flushes: 0 };
  const trace = [];
  let fault;
  let locked = false;
  let uuid = 0;
  function operation(name) {
    trace.push(name);
    if (fault?.name === name && --fault.occurrence === 0) {
      fault = undefined;
      throw Error('Injected failure during ' + name);
    }
  }
  function addSheet(name, rows = []) {
    let capacity = Math.max(20, rows.length);
    const sheet = {
      rows, getName: () => name, getFrozenRows: () => name === 'MAIN' ? 3 : 1,
      getMaxRows: () => Math.max(capacity, rows.length), getLastRow: () => rows.length,
      getLastColumn: () => rows.reduce((max, row) => Math.max(max, row.length), 0),
      insertRowsAfter(row, count) { assert.equal(row, sheet.getMaxRows()); capacity = row + count; },
      deleteRow(row) {
        assert(row >= 1 && row <= rows.length);
        operation(name + '.deleteRow');
        rows.splice(row - 1, 1);
        capacity--;
      },
      appendRow(values) {
        operation(name + '.appendRow');
        rows.push(Array.from(values));
        capacity = Math.max(capacity, rows.length);
        return sheet;
      },
      getDataRange() { return sheet.getRange(1, 1, Math.max(1, rows.length), Math.max(1, sheet.getLastColumn())); },
      getRange(row, col, height = 1, width = 1) {
        assert([row, col, height, width].every(n => Number.isInteger(n) && n > 0));
        function get(display) {
          metrics[display ? 'displayReads' : 'rawReads']++;
          metrics.cellsRead += height * width;
          return Array.from({length: height}, (_, r) => Array.from({length: width}, (_, c) => {
            const cell = rows[row - 1 + r]?.[col - 1 + c] ?? '';
            const value = cell?.formula ? cell.display : cell;
            if (!display) return value;
            return value instanceof Date ? value.toISOString() : String(value);
          }));
        }
        function set(values, method) {
          assert.equal(values.length, height);
          operation(name + '.' + method);
          values.forEach((line, r) => {
            assert.equal(line.length, width);
            while (rows.length < row + r) rows.push([]);
            line.forEach((v, c) => { rows[row - 1 + r][col - 1 + c] = v; });
          });
        }
        return {
          getDisplayValues: () => get(true), getValues: () => get(false),
          getValue: () => get(false)[0][0],
          setValue: v => set([[v]], 'setValue'), setValues: v => set(v, 'setValues')
        };
      }
    };
    sheets[name] = sheet;
    return sheet;
  }
  const book = {getSheetByName: name => sheets[name], getSheets: () => Object.values(sheets), insertSheet: addSheet};
  const context = vm.createContext({
    Date: FixedDate,
    SpreadsheetApp: {
      openById(id) { assert.equal(id, 'local-tracker'); metrics.opens++; return book; },
      flush() { metrics.flushes++; operation('flush'); }
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: name => properties[name] ?? null,
      setProperty: (name, value) => { properties[name] = value; }
    }) },
    Utilities: {
      getUuid: () => '00000000-0000-4000-8000-' + String(++uuid).padStart(12, '0'),
      DigestAlgorithm: {SHA_256: 'sha256'}, Charset: {UTF_8: 'utf8'},
      computeDigest: (algorithm, raw, charset) => Array.from(crypto.createHash(algorithm).update(raw, charset).digest())
    },
    LockService: {getScriptLock: () => ({
      waitLock() { operation('lock'); assert.equal(locked, false); locked = true; },
      releaseLock() { assert(locked); locked = false; }
    })},
    ContentService: {
      MimeType: {JSON: 'json'},
      createTextOutput: value => ({ setMimeType() { return this; }, getContent: () => value })
    }
  });
  vm.runInContext(fs.readFileSync(path.join(dir, 'sus-dashboard-reference.gs'), 'utf8'), context);
  const formula = display => ({formula: '=ARRAYFORMULA(local_fixture)', display});
  addSheet('ACCESS', [['ID Number', 'Name', 'Level'], ['901', 'Admin', 'ADMIN'], ['902', 'Tracker', 'TRACKER'], ['903', 'Viewer', 'DASHBOARD']]);
  const main = addSheet('MAIN', [['Member roster'], ['Email', 'ID Number', 'Full Name', 'Requires ID?', 'Nickname', 'Department', 'Batch', 'ID Location', 'SUS'], ['SET']]);
  const inventory = addSheet('INVENTORY', [['ID Number', 'Full Name']]);
  for (let i = 0; i < memberCount; i++) {
    const id = String(100001 + i);
    main.rows.push(['member-' + id + '@example.invalid', id, 'Member ' + id, 'Yes', '', '', '', '', 'X']);
    inventory.rows.push([id, formula('Member ' + id)]);
  }
  addSheet('W/Proj', [['Full Name', 'Student ID'], [formula(''), '']]);
  addSheet('DEPLOYED', [['', formula('')]]);
  addSheet('PRINTING', [['ID Number', 'Print Name']]);
  addSheet('CBAB', [['ID Number', 'Name'], ['100001', 'Member 100001']]);
  addSheet('ACTIVITY_LOG', [Array.from(context.SUS_DASHBOARD.ACTIVITY_HEADERS)]);
  function request(action, args = {}, method = 'POST') {
    const params = {action, token: 'fixture', actorId: '901', ...args};
    const result = method === 'GET' ? context.doGet({parameter: params}) :
      context.doPost({parameter: {}, postData: {contents: JSON.stringify(params)}});
    assert.equal(locked, false, 'Script lock should be released when the request returns');
    return JSON.parse(result.getContent());
  }
  function snapshot() {
    const rows = Object.fromEntries(Object.entries(sheets).map(([name, sheet]) => [name, sheet.rows]));
    return JSON.parse(JSON.stringify({rows, properties}));
  }
  return {sheets, metrics, trace, request, snapshot, addSheet, failOnce: (name, occurrence = 1) => { fault = {name, occurrence}; }};
}
module.exports = { createTracker };

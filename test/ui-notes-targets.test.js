'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const views = fs.readFileSync(path.join(__dirname, '..', 'server', 'views.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'finance.css'), 'utf8');
assert.ok(views.includes('<small id="fin-budget-remove">Leave this blank to remove this budget.</small>'), 'the removal instruction is persistent');
assert.ok(views.includes('aria-describedby="fin-budget-remove"'), 'the amount field names the instruction');
assert.ok(views.includes('placeholder="300.00"'), 'the placeholder is only an example');
assert.ok(css.includes('box-sizing: border-box; width: 100%;'), 'fields cannot exceed their grid cell');
assert.ok(css.includes('.fin-field small {'), 'the persistent hint has a style');
console.log('ui-notes-targets: Finance budget hint and field widths pass');

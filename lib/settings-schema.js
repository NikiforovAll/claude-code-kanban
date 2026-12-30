'use strict';

// The `settings` list of an app (hub-app.json), a mod (mod.json) and a dock add-on (addon.json): one format, one set of checks.

const path = require('node:path');

const KEY_RE = /^[a-zA-Z][a-zA-Z0-9]{0,31}$/;
const MAX_SETTINGS = 20;
const MAX_TEXT = 500;
const SCOPES = ['session', 'project', 'global'];
// The placeholders of an add-on's address that Kanban fills itself, so no setting can have their name.
const BOARD_KEYS = ['sessionId', 'cwd', 'project'];
const LINE_BREAK_OR_CONTROL = /[\p{Cc}\u2028\u2029]/u;

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const plainText = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max && !/[<>]/.test(v);
const isText = (s) => s.type === 'text' || s.type === 'folder';

/** Why `value` does not fit the setting, or null. An empty text or folder is a value. */
function settingValueError(s, value) {
  if (s.type === 'boolean') return typeof value === 'boolean' ? null : 'must be a boolean';
  if (s.type === 'choice') return s.options.some((o) => o.value === value) ? null : `must be one of ${s.options.map((o) => o.value).join(', ')}`;
  if (typeof value !== 'string' || value.length > MAX_TEXT || LINE_BREAK_OR_CONTROL.test(value)) return `must be one line of at most ${MAX_TEXT} characters`;
  return s.type === 'folder' && value && !path.isAbsolute(value) ? 'must be the full path of a folder' : null;
}

const validSettingValue = (s, value) => settingValueError(s, value) === null;

const settingDefault = (s) => s.default ?? (isText(s) ? '' : undefined);

function optionsError({ options }) {
  if (!Array.isArray(options) || options.length < 2 || options.length > 6) return 'options is not a list of 2 to 6';
  for (const o of options) {
    if (!isObject(o) || typeof o.value !== 'string' || !o.value || !plainText(o.label, 30)) return 'an option has no string value or plain-text label';
  }
  return new Set(options.map((o) => o.value)).size === options.length ? null : 'two options share a value';
}

// `scopes` and `required` are for an add-on: an app and a mod have one value for the whole hub, and nothing asks for it.
function addonFieldsError({ scopes, required, ...s }, addon) {
  if (!addon) return scopes === undefined && required === undefined ? null : 'scopes and required are for an add-on only';
  if (BOARD_KEYS.includes(s.key)) return `the board fills {${s.key}} itself, so use another key`;
  if (scopes !== undefined && (!Array.isArray(scopes) || !scopes.length || !scopes.every((x) => SCOPES.includes(x)))) {
    return `scopes is not a list with some of ${SCOPES.join(', ')}`;
  }
  if (required === undefined) return null;
  if (typeof required !== 'boolean') return 'required is not a boolean';
  if (required && !isText(s)) return 'only a text or a folder can be required';
  return required && s.default !== undefined ? 'a required setting has no default' : null;
}

function settingError(s, addon) {
  if (!isObject(s) || typeof s.key !== 'string' || !KEY_RE.test(s.key)) return `settings entry has no key matching ${KEY_RE}`;
  const at = `settings "${s.key}"`;
  if (!plainText(s.label, 60)) return `${at}: label is not plain text of 60 characters or fewer`;
  if (s.help !== undefined && !plainText(s.help, 200)) return `${at}: help is not plain text of 200 characters or fewer`;
  if (!['boolean', 'choice', 'text', 'folder'].includes(s.type)) return `${at}: type is not boolean, choice, text or folder`;
  if (s.placeholder !== undefined && !(isText(s) && plainText(s.placeholder, 100))) {
    return `${at}: placeholder is not plain text of 100 characters or fewer for a text or a folder`;
  }
  const err = (s.type === 'choice' && optionsError(s)) || addonFieldsError(s, addon);
  return err ? `${at}: ${err}` : null;
}

function settingDefaultError(s) {
  if (s.default === undefined && isText(s)) return null;
  const err = settingValueError(s, s.default);
  return err && `settings "${s.key}": default ${err}`;
}

/**
 * What is wrong with a `settings` list, or null.
 * @param {object[]|undefined} settings
 * @param {{stored?: object[], addon?: boolean}} [o] `stored` is the part of the list that needs a default
 */
function settingsError(settings, { stored = settings, addon = false } = {}) {
  if (settings === undefined) return null;
  if (!Array.isArray(settings) || settings.length > MAX_SETTINGS) return `settings is not a list of up to ${MAX_SETTINGS}`;
  for (const s of settings) {
    const err = settingError(s, addon);
    if (err) return err;
  }
  if (new Set(settings.map((s) => s.key)).size !== settings.length) return 'two settings share a key';
  return stored?.map(settingDefaultError).find(Boolean) ?? null;
}

/** Whether a value of an add-on's setting can apply at `scope`. */
const allowsScope = (s, scope) => !s.scopes || s.scopes.includes(scope);

module.exports = { BOARD_KEYS, SCOPES, allowsScope, plainText, settingDefault, settingValueError, settingsError, validSettingValue };

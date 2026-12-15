// The dialect is derived from the bundle's structure (#340): every war.app build renames the reader's
// methods and helpers, hotfixes included. These synthetic clients have the shape of war.app's generated
// code (a haxe Input, a BinaryReader over it, the Serializer helpers, SharedUtility's date and guid
// readers, MessagePump's identity, Enumerable's Range/Select/ToArray, the wrapper classes) with two
// made-up name sets; every name and value is invented, nothing is taken from the real bundle.
import { describe, expect, it } from 'vitest';
import { Reader, Writer } from '../../src/protocol/codec.js';
import { bundleReader, canonicalize, DialectError, deriveDialect, SERIALIZER_TEMPLATES } from '../../src/protocol/dialect.js';
import { BundleInterpreter, InterpError, parseBundle } from '../../src/protocol/interp.js';
import { BundleError, WarappBundle } from '../../src/protocol/bundle.js';

interface Names {
  input: string;
  bytesInput: string;
  reader: string;
  ser: string;
  util: string;
  pump: string;
  en: string;
  // Input methods
  readByte: string;
  i32: string;
  i16: string;
  u16: string;
  f32: string;
  f64: string;
  // BinaryReader methods
  varint: string;
  raw: string;
  int32: string;
  bool: string;
  u8a: string;
  u8b: string;
  str: string;
  rf64: string;
  rf32: string;
  ru16: string;
  ri16: string;
  // Serializer helpers
  h: Record<'int32' | 'string' | 'bool' | 'u8' | 'f32' | 'f64' | 'ts' | 'date' | 'guid' | 'u16' | 'bytes' | 'listPush' | 'listIdx' | 'listSet' | 'dict', string>;
  // SharedUtility
  date: string;
  guid: string;
  parseLong: string;
  // wrappers
  nint: string;
  ts: string;
  dt: string;
  // the class read
  lgi: string;
  // the class registry table, and every class's reader static
  table: string;
  read: string;
  protocol: number;
}

const A: Names = {
  input: 'In1', bytesInput: 'Bi1', reader: 'Br1', ser: 'P', util: 'O', pump: 'za', en: 'E',
  readByte: 'rbA', i32: 'riA', i16: 'rsA', u16: 'ruA', f32: 'rfA', f64: 'rdA',
  varint: 'vA', raw: 'xA', int32: 'iA', bool: 'bA', u8a: 'uA', u8b: 'uB', str: 'sA', rf64: 'dA', rf32: 'fA', ru16: 'wA', ri16: 'hA',
  h: { int32: 'Ya', string: 'wc', bool: 'Yc', u8: 'uq', f32: 'Ao', f64: 'ak', ts: 'uy', date: 'Td', guid: 'tL', u16: 'Z5', bytes: 'sL', listPush: 'Sd', listIdx: 'ms', listSet: 'uL', dict: 'ef' },
  date: 'Nd1', guid: 'Qg1', parseLong: 'pL1',
  nint: 'Z', ts: 'Ts1', dt: 'Dt1', lgi: 'Lg1', table: 'W', read: 'Ha', protocol: 243,
};

const B: Names = {
  input: 'Qx9', bytesInput: 'Kk', reader: 'Mu', ser: 'Sr', util: 'Ut', pump: 'Mp', en: 'D',
  readByte: 'ZQ', i32: 'wza', i16: 'Dyd', u16: 'Eyd', f32: 'Cyd', f64: 'Byd',
  varint: 'N6c', raw: 'bT', int32: 'Tg', bool: 'Ua', u8a: 'JIb', u8b: 'bc', str: 'WJ', rf64: 'b5a', rf32: 'Wm', ru16: 'KIb', ri16: 'X6c',
  h: { int32: 'Ya', string: 'tc', bool: '$c', u8: 'cq', f32: 'Go', f64: 'dk', ts: 'My', date: 'Wd', guid: 'LL', u16: 'G6', bytes: 'KL', listPush: 'Jd', listIdx: 'vs', listSet: 'ML', dict: 'ff' },
  date: 'S6c', guid: 'V6c', parseLong: 'vw',
  nint: 'Zq', ts: 'dcT', dt: 'fcD', lgi: 'Lg9', table: 'X', read: 'Ka', protocol: 245,
};

/** A synthetic client in war.app's shape, with the given names. */
function client(n: Names, opts: { dropReader?: boolean; dropBool?: boolean } = {}): string {
  const tryRet = (body: string) => `function(){try{return ${body}}catch(a){if(Y.Nb(a).unwrap()instanceof XA)throw Y.sa(new Gy);throw a;}}`;
  const h = n.h;
  const lines = [
    `${n.table}["haxe.io.Input"]=${n.input};${n.input}.aa="haxe.io.Input";${n.input}.prototype={` +
      `${n.readByte}:function(){throw new SQ(null,null,{fileName:"haxe/io/Input.hx",lineNumber:53,className:"haxe.io.Input",methodName:"readByte"});},` +
      `${n.f32}:function(){return wt.Fl(this.${n.i32}())},` +
      `${n.f64}:function(){var a=this.${n.i32}(),b=this.${n.i32}();return this.big?wt.Db(b,a):wt.Db(a,b)},` +
      `${n.i16}:function(){var a=this.${n.readByte}(),b=this.${n.readByte}();a=this.big?b|a<<8:a|b<<8;return 0!=(a&32768)?a-65536:a},` +
      `${n.u16}:function(){var a=this.${n.readByte}(),b=this.${n.readByte}();return this.big?b|a<<8:a|b<<8},` +
      `${n.i32}:function(){var a=this.${n.readByte}(),b=this.${n.readByte}(),d=this.${n.readByte}(),e=this.${n.readByte}();return this.big?e|d<<8|b<<16|a<<24:a|b<<8|d<<16|e<<24},va:${n.input}};`,
    `${n.table}["haxe.io.BytesInput"]=${n.bytesInput};${n.bytesInput}.prototype=Fa(${n.input}.prototype,{${n.readByte}:function(){return this.b[this.pos++]},va:${n.bytesInput}});`,
  ];
  if (!opts.dropReader) {
    const methods = [
      `${n.varint}:function(){for(var a,b=0,d=0;;){if(35==d)throw Y.sa(new Pa("Bad format"));a=this.${n.u8b}();b|=(a&127)<<d;d+=7;if(0==(a&128))break}return b}`,
      `${n.raw}:function(a){try{for(var b=new Nl(new ArrayBuffer(a)),d=0;d<a;){var e=this.${n.u8a}();b.b[d++]=e}return b}catch(f){throw f;}}`,
      `${n.int32}:${tryRet(`this.q.${n.i32}()`)}`,
      `${n.ru16}:${tryRet(`this.q.${n.u16}()`)}`,
      `${n.ri16}:${tryRet(`this.q.${n.i16}()`)}`,
      `${n.str}:function(){try{var a=this.${n.varint}(),b=this.${n.raw}(a);return b.dec(0,b.length)}catch(d){throw d;}}`,
      opts.dropBool ? '' : `${n.bool}:${tryRet(`0!=this.q.${n.readByte}()`)}`,
      `${n.rf64}:${tryRet(`this.q.${n.f64}()`)}`,
      `${n.rf32}:${tryRet(`this.q.${n.f32}()`)}`,
      `${n.u8b}:${tryRet(`this.${n.u8a}()`)}`,
      `${n.u8a}:function(){return this.q.${n.readByte}()}`,
      `xc:function(){}`,
    ].filter(Boolean);
    lines.push(`${n.table}["system.io.BinaryReader"]=${n.reader};${n.reader}.aa="system.io.BinaryReader";${n.reader}.prototype={${methods.join(',')},va:${n.reader}};`);
  }
  lines.push(
    `${n.table}["system.Nullable_Int"]=${n.nint};function ${n.nint}(a){this.v=a}`,
    `${n.table}["system.TimeSpan"]=${n.ts};function ${n.ts}(a){this.ms=a}`,
    `${n.table}["system.DateTime"]=${n.dt};function ${n.dt}(a){this.t=a}`,
    `${n.table}["system.CsRef"]=Cr1;function Cr1(a){this.fa=a}`,
    `${n.table}["system.collections.generic.Dictionary"]=Dc1;function Dc1(a){}`,
    `${n.table}["system.collections.generic.HashSet"]=Hs1;function Hs1(){}`,
    `${n.table}["warlight.shared.Assert"]=ta;`,
    `${n.table}["warlight.shared.SharedUtility"]=${n.util};`,
    `${n.util}.${n.parseLong}=function(a){if(null==a)throw Y.sa(new bx("ParseLongSafe(null)"));return parseFloat(a)};`,
    `${n.util}.Fz=function(a,b,d){var e=new Cr1(null);return a.Vg(b,e)?e.fa:d};`,
    `${n.util}.${n.date}=function(a){a=a.${n.rf64}();return 2524556148E5<=a?new ${n.dt}(3155378976E9):-2524556148E5>=a?new ${n.dt}(0):new ${n.dt}(a+${n.util}.ep)};`,
    `${n.util}.ep=946684800000;`,
    `${n.util}.${n.guid}=function(a){a=a.${n.raw}(16);for(var b="",d=0;d<16;)b+=a.b[d++];return b};`,
    `${n.table}["warlight.shared.MessagePump"]=${n.pump};${n.pump}.rc=function(a){return a};`,
    `${n.table}["system.linq.Enumerable"]=${n.en};${n.en}.Range=function(a,b){for(var d=[],e=0;e<b;){var f=e++;d[f]=f+a}return d};`,
    `${n.en}.Za=function(a,b){for(var d=[],e=0;e<a.length;){var f=a[e];++e;d.push(b(f))}return d};`,
    `${n.en}.Sa=function(a){for(var b=[],d=0;d<a.length;){var e=a[d];++d;b.push(e)}return b};`,
    `${n.table}["warlight.shared.Serializer"]=${n.ser};${n.ser}.aa="warlight.shared.Serializer";`,
    `${n.ser}.wbx=function(a,b){b.pk(a)};`,
    `${n.ser}.${h.u16}=function(a){return a.${n.ru16}()};`,
    `${n.ser}.${h.int32}=function(a){return a.${n.int32}()};`,
    `${n.ser}.${h.string}=function(a){return a.${n.bool}()?a.${n.str}():null};`,
    `${n.ser}.${h.guid}=function(a){return ${n.util}.${n.guid}(a)};`,
    `${n.ser}.${h.f64}=function(a){return a.${n.rf64}()};`,
    `${n.ser}.${h.date}=function(a){return ${n.util}.${n.date}(a)};`,
    `${n.ser}.${h.bool}=function(a){return a.${n.bool}()};`,
    `${n.ser}.${h.u8}=function(a){return a.${n.u8b}()};`,
    `${n.ser}.${h.f32}=function(a){return a.${n.rf32}()};`,
    `${n.ser}.${h.ts}=function(a){a=a.${n.rf64}();return-922336666814565>=a?${n.ts}.mn:922336666814565<=a?${n.ts}.mx:new ${n.ts}(a)};`,
    `${n.ser}.${h.bytes}=function(a){var b=a.${n.int32}();return-1==b?null:a.${n.raw}(b)};`,
    `${n.ser}.${h.dict}=function(a,b,d){a=a.${n.int32}();if(-1==a)return null;for(var e=new Dc1(a),f=0;f<a;){var g=b();ta.Da(!e.jb(g),"Dupe keys deserialized");e.U(g,d());++f}return e};`,
    `${n.ser}.${h.listPush}=function(a,b){a=a.${n.int32}();if(-1==a)return null;for(var d=[],e=0;e<a;)d.push(b()),++e;return d};`,
    `${n.ser}.${h.listSet}=function(a,b){a=a.${n.int32}();if(-1==a)return null;for(var d=new Hs1,e=0;e<a;)d.U(b()),++e;return d};`,
    `${n.ser}.${h.listIdx}=function(a,b){a=a.${n.int32}();if(-1==a)return null;for(var d=[],e=0;e<a;)d[e]=b(),++e;return d};`,
    // A class read through the helpers, defaulting the protocol like every reader.
    `${n.table}["warlight.shared.LatestGameInfo"]=${n.lgi};function ${n.lgi}(){}`,
    `${n.lgi}.${n.read}=function(a,b,d){null==d&&(d=${n.protocol});var e=new ${n.lgi};e.turn=${n.ser}.${h.int32}(a);e.ok=${n.ser}.${h.bool}(a);` +
      `e.k=${n.ser}.${h.u8}(a);e.name=${n.ser}.${h.string}(a);e.ids=a.${n.bool}()?${n.ser}.${h.listPush}(a,function(){return ${n.ser}.${h.int32}(a)}):null;` +
      `e.cap=a.${n.bool}()?new ${n.nint}(${n.ser}.${h.int32}(a)):new ${n.nint};e.ver=d;return e};`,
    `function Xa1(){}${n.table}["warlight.shared.Other1"]=Xa1;Xa1.${n.read}=function(a,b,d){null==d&&(d=${n.protocol});return null};`,
    `function Xa2(){}${n.table}["warlight.shared.Other2"]=Xa2;Xa2.${n.read}=function(a,b,d){null==d&&(d=${n.protocol});return null};`,
  );
  return lines.join('\n');
}

const board = () =>
  new Writer()
    .int32(7)
    .bool(true)
    .u8(3)
    .string('north')
    .bool(true)
    .list([4, 5], (w, v) => w.int32(v))
    .bool(true)
    .int32(9)
    .bytes();

describe('deriveDialect (#340): names by structure, not by build', () => {
  for (const [label, n] of [
    ['a v6.07-shaped build', A],
    ['a renamed build', B],
  ] as const) {
    it(`finds every reader method, helper and wrapper of ${label}`, () => {
      const d = deriveDialect(parseBundle(client(n)));
      expect(d).not.toBeNull();
      expect(d!.readerMethods).toMatchObject({
        [n.varint]: 'varint',
        [n.raw]: 'raw',
        [n.int32]: 'int32',
        [n.bool]: 'bool',
        [n.u8a]: 'u8',
        [n.u8b]: 'u8',
        [n.str]: 'string',
        [n.rf64]: 'float64',
        [n.rf32]: 'float32',
        [n.ru16]: 'uint16',
        [n.ri16]: 'int16',
      });
      const h = n.h;
      expect(d!.statics[n.ser]).toEqual({
        [h.int32]: 'int32',
        [h.string]: 'string',
        [h.bool]: 'bool',
        [h.u8]: 'u8',
        [h.f32]: 'float32',
        [h.f64]: 'float64',
        [h.ts]: 'timespan',
        [h.date]: 'date',
        [h.guid]: 'guid',
        [h.u16]: 'uint16',
        [h.bytes]: 'bytes',
        [h.listPush]: 'list',
        [h.listIdx]: 'list',
        [h.listSet]: 'list',
        [h.dict]: 'dict',
      });
      expect(d!.statics[n.util]).toEqual({ [n.parseLong]: 'identity', Fz: 'identity' });
      expect(d!.statics[n.pump]).toEqual({ rc: 'identity' });
      expect(d!.statics[n.en]).toEqual({ Range: 'range', Za: 'select', Sa: 'toArray' });
      expect(d!.wrappers).toEqual(expect.arrayContaining([n.nint, n.ts, n.dt, 'Cr1']));
      expect(d!.serializer).toBe(n.ser);
      expect(d!.protocol).toBe(n.protocol);
    });

    it(`reads a class through the derived names, and verifies the count helpers, in ${label}`, () => {
      const interp = new BundleInterpreter(parseBundle(client(n)), { version: n.protocol });
      expect(interp.derived).toBe(true);
      expect(interp.helperClass).toBe(n.ser);
      expect([...interp.requiredHelpers].sort()).toEqual([n.h.bool, n.h.int32, n.h.u8].sort());
      const check = interp.verifyDialect();
      expect(check.mismatched).toEqual([]);
      for (const name of interp.requiredHelpers) expect(check.verified).toContain(`${n.ser}.${name}`);
      expect(interp.readClass('warlight.shared.LatestGameInfo', new Reader(board()))).toEqual({
        $type: 'warlight.shared.LatestGameInfo',
        turn: 7,
        ok: true,
        k: 3,
        name: 'north',
        ids: [4, 5],
        cap: 9,
        ver: n.protocol,
      });
    });
  }

  it('is null when the BinaryReader cannot be found or a reader role is missing: the built-in names are used', () => {
    expect(deriveDialect(parseBundle(client(B, { dropReader: true })))).toBeNull();
    expect(deriveDialect(parseBundle(client(B, { dropBool: true })))).toBeNull();
    const interp = new BundleInterpreter(parseBundle(client(B, { dropReader: true })), { version: 245 });
    expect(interp.derived).toBe(false);
    expect(interp.helperClass).toBe('P');
  });

  it('canonical forms ignore every minified name but keep reader roles and class types', () => {
    const roleOf = (n: string) => ({ Og: 'int32', Tg: 'int32', Ua: 'bool' })[n];
    const typeOf = (n: string) => ({ ec: 'system.TimeSpan', dcT: 'system.TimeSpan' })[n];
    const a = canonicalize('function(a){return a.Ua()?a.Og():new ec(0)}', roleOf, typeOf);
    const b = canonicalize('function(q){return q.Ua()?q.Tg():new dcT(0)}', roleOf, typeOf);
    expect(a).toBe(b);
    expect(a).toBe('function ( #0 ) { return #0 . @bool ( ) ? #0 . @int32 ( ) : new @T:system.TimeSpan ( 0 ) }');
    expect(Object.values(SERIALIZER_TEMPLATES)).toContain('dict');
  });
});

describe('a client speaking another protocol is refused at load (#340)', () => {
  it('a build whose readers default to another protocol than this server speaks is not used', () => {
    const err = (() => {
      try {
        new WarappBundle(client(A), '243build');
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(err).toBeInstanceOf(BundleError);
    expect((err as BundleError).kind).toBe('protocol-mismatch');
    expect((err as Error).message).toMatch(/speaks protocol 243, and this server speaks 245/);
    expect((err as Error).message).toMatch(/older client/);
  });

  it('a build speaking this server protocol loads with its own derived names', () => {
    const b = new WarappBundle(client(B), '245build');
    expect(b.protocol).toBe(245);
    expect(b.derivedDialect).toBe(true);
    expect(b.readClass('warlight.shared.LatestGameInfo', new Reader(board()))).toMatchObject({ turn: 7, name: 'north', ver: 245 });
  });

  it("finds every class's reader whatever the minifier called it (client 6.10 renamed `Ha` to `Ka`)", () => {
    expect(bundleReader(client(A))).toBe('Ha');
    expect(bundleReader(client(B))).toBe('Ka');
    expect(bundleReader('W["a.B"]=Bb;Bb.zz=function(a,b,d){null==d&&(d=245);return null};')).toBeUndefined();
    const b = new WarappBundle(client(B), 'renamed');
    expect(b.fieldsReadAs('warlight.shared.LatestGameInfo', 'warlight.shared.Other1')).toEqual([]);
    const nested = client(B).replace('e.ver=d;return e}', 'e.sub=a.Ua()?Xa1.Ka(a,e,d):null;return e}');
    expect(new WarappBundle(nested, 'nested').fieldsReadAs('warlight.shared.LatestGameInfo', 'warlight.shared.Other1')).toEqual(['sub']);
  });

  it('a build naming its readers after a prototype key is refused', () => {
    const src = client({ ...B, read: 'constructor' });
    expect((thrown(() => new BundleInterpreter(parseBundle(src))) as InterpError).kind).toBe('forbidden');
  });

  it('a build whose board reader cannot be found is refused at load, so a recorded build stands in', () => {
    // Every helper verifies, yet no board would decode: 6.10 looked exactly like this before its reader name was derived.
    const src = client(B).replace(/Lg9\.Ka=/, 'Lg9.Zz=');
    const e = thrown(() => new WarappBundle(src, 'unreadable')) as BundleError;
    expect(e).toBeInstanceOf(BundleError);
    expect(e.kind).toBe('dialect-mismatch');
    expect(e.message).toMatch(/board/);
  });

  it('a newer protocol says the server needs an update', () => {
    expect(() => new WarappBundle(client({ ...B, protocol: 246 }), '246build')).toThrow(/needs an update/);
  });
});

/** What `fn` threw (undefined when it returned). */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
}

describe('a bundle cannot reach a prototype through the dialect tables', () => {
  // The derived tables are keyed by the bundle's own names: a Serializer registered as `__proto__`
  // wrote its helper roles onto Object.prototype (every object, process.env included), and one
  // registered as `constructor` onto the global Object (`Object.keys` replaced by a string).
  const KEYS = ['Ya', 'tc', '$c', 'cq', 'keys'];
  const clean = (keys: typeof Object.keys) => {
    for (const k of KEYS) delete (Object.prototype as unknown as Record<string, unknown>)[k];
    for (const k of KEYS.slice(0, -1)) delete (Object as unknown as Record<string, unknown>)[k];
    Object.keys = keys;
  };

  const cases: ReadonlyArray<readonly [string, Names]> = [
    ['a Serializer registered as __proto__', { ...B, ser: '__proto__' }],
    ['a Serializer registered as constructor', { ...B, ser: 'constructor' }],
    ['a Serializer registered as prototype', { ...B, ser: 'prototype' }],
    ['a helper named __proto__', { ...B, h: { ...B.h, int32: '__proto__' } }],
    ['a helper named constructor', { ...B, h: { ...B.h, bool: 'constructor' } }],
    ['a reader method named constructor', { ...B, int32: 'constructor' }],
    ['a reader method named __proto__', { ...B, bool: '__proto__' }],
    ['an Input class registered as constructor', { ...B, input: 'constructor' }],
    ['a wrapper class registered as __proto__', { ...B, nint: '__proto__' }],
  ];
  for (const [label, names] of cases) {
    it(`refuses ${label}, leaving every host object as it was`, () => {
      const keys = Object.keys;
      try {
        const src = client(names);
        expect(thrown(() => deriveDialect(parseBundle(src)))).toBeInstanceOf(DialectError);
        const e = thrown(() => new BundleInterpreter(parseBundle(src)));
        expect(e).toBeInstanceOf(InterpError);
        expect((e as InterpError).kind).toBe('forbidden');
        // Through the production entry point: refused like a client whose readers differ, so a recorded build stands in.
        const b = thrown(() => new WarappBundle(src, 'hostile'));
        expect(b).toBeInstanceOf(BundleError);
        expect((b as BundleError).kind).toBe('dialect-mismatch');
        for (const k of KEYS) {
          expect(Object.hasOwn(Object.prototype, k), k).toBe(false);
          expect(process.env[k]).toBeUndefined();
        }
        for (const k of KEYS.slice(0, -1)) expect(Object.hasOwn(Object, k), k).toBe(false);
        expect(Object.keys).toBe(keys);
      } finally {
        clean(keys);
      }
    });
  }

  it('refuses a constructor helper that would replace Object.keys', () => {
    const keys = Object.keys;
    try {
      const src = `${client({ ...B, ser: 'constructor' })}\nconstructor.keys=function(a){return a.${B.int32}()};`;
      expect((thrown(() => new BundleInterpreter(parseBundle(src))) as InterpError).kind).toBe('forbidden');
      expect(Object.keys).toBe(keys);
    } finally {
      clean(keys);
    }
  });

  it('keeps every derived table without a prototype', () => {
    const d = deriveDialect(parseBundle(client(B)))!;
    expect(Object.getPrototypeOf(d.readerMethods)).toBeNull();
    expect(Object.getPrototypeOf(d.statics)).toBeNull();
    for (const table of Object.values(d.statics)) expect(Object.getPrototypeOf(table)).toBeNull();
    // An inherited name is never a role.
    expect(d.readerMethods.toString).toBeUndefined();
    expect(d.statics.hasOwnProperty).toBeUndefined();
  });
});

describe('a bundle load is bounded in time', () => {
  /** The renamed build with `n` more Serializer statics, after a one-line pad of `mb` megabytes. */
  const padded = (mb: number, n: number) => {
    let tail = '';
    for (let i = 0; i < n; i++) tail += `${B.ser}.k${i}=function(a){return a.${B.int32}()+${i}};`;
    return `${client(B)}\n/*${'x'.repeat(mb * 1024 * 1024)}*/${tail}`;
  };

  it('derives the dialect of thousands of definitions on one long line in time linear in what it reads', { timeout: 30_000 }, () => {
    // Each parse used to scan back to the line start (megabytes) before reading a character: 4,000
    // statics on a 16 MB line took about half a minute, these minutes on a loaded machine.
    const b = parseBundle(padded(4, 4000));
    const t = performance.now();
    const d = deriveDialect(b);
    expect(performance.now() - t).toBeLessThan(10_000);
    expect(d!.statics[B.ser]![B.h.int32]).toBe('int32');
  });

  it('ends the derivation at the load deadline, refused like a client this server cannot check', () => {
    let clock = 0;
    const tick = { now: () => (clock += 1), maxLoadMillis: 50 };
    const e = thrown(() => new BundleInterpreter(parseBundle(padded(0, 200)), tick));
    expect(e).toBeInstanceOf(InterpError);
    expect((e as InterpError).kind).toBe('budget');
    expect((e as Error).message).toMatch(/bundle load ran past 50 ms/);
    clock = 0;
    const b = thrown(() => new WarappBundle(padded(0, 200), 'slow', tick));
    expect(b).toBeInstanceOf(BundleError);
    expect((b as BundleError).kind).toBe('dialect-unverified');
    expect((b as Error).message).toMatch(/could not be checked within the load's bounds/);
  });

  it('ends the dialect check at the same deadline, counted from construction', () => {
    let clock = 0;
    const interp = new BundleInterpreter(parseBundle(client(B)), { version: 245, now: () => clock, maxLoadMillis: 1000 });
    clock = 1001;
    expect(() => interp.verifyDialect()).toThrow(/bundle load ran past 1000 ms/);
    const ok = new BundleInterpreter(parseBundle(client(B)), { version: 245, now: () => 0, maxLoadMillis: 1000 });
    expect(ok.verifyDialect().mismatched).toEqual([]);
  });
});

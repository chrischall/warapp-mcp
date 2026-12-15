// A hand-written synthetic bundle carrying the classes a GetGameSettings reply reads (#860): `GameSettings`, a type byte
// then 80 fields with the mods (a dict of mod id → `ModGame`) at 58, and `ModGame` (the mod id, then its settings text),
// in the same *shape* as war.app's generated readers. Every other field is a placeholder of this file's own choosing;
// every var, field name and value here is made up, nothing is taken from the real bundle. `writeGameSettings`
// encodes matching bytes with this project's Writer.
import type { Writer } from '../../src/protocol/codec.js';
import { REQUIRED_HELPER_DEFS } from './mini-bundle.js';

const BEFORE_MODS = 58;
/** Where the cards (a dict of card id → card) are, among the fields before the mods. */
const CARDS = 40;
const AFTER_MODS = 21;

export const MODS_BUNDLE = [
  REQUIRED_HELPER_DEFS,
  'function Sgs(){}function Smg(){}',
  'W["warlight.shared.mods.ModGame"]=Smg;Smg.Ha=function(a){var b=new Smg;b.k1=P.Ya(a);b.k2=P.wc(a);return b};',
  // CardGameCustom: a duration, its text, a behaviour, its image, the mod, the name, then the base: the card id, three counts and a weight.
  'function Scc(){}W["warlight.shared.CardGameCustom"]=Scc;Scc.Ha=function(a){var b=new Scc;b.c0=P.Ya(a);b.c1=P.wc(a);b.c2=P.Ya(a);b.c3=P.wc(a);' +
    'b.c4=P.Ya(a);b.c5=P.wc(a);b.c6=P.Ya(a);b.c7=P.Ya(a);b.c8=P.Ya(a);b.c9=P.Ya(a);b.ca=P.Ya(a);return b};',
  'W["warlight.shared.GameSettings"]=Sgs;Sgs.Ha=function(a,b,d){null==d&&(d=245);var t=P.uq(a);var e=new Sgs;' +
    Array.from({ length: BEFORE_MODS }, (_, i) =>
      i === CARDS
        ? `e.s${i}=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return a.Ua()?Scc.Ha(a):null}):null;`
        : `e.s${i}=P.Ya(a);`,
    ).join('') +
    'e.s58=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return a.Ua()?Smg.Ha(a):null}):null;' +
    Array.from({ length: AFTER_MODS }, (_, i) => `e.s${i + BEFORE_MODS + 1}=P.Ya(a);`).join('') +
    'return e};',
].join('\n');

/** A card a mod added. */
export interface SyntheticCustomCard {
  id: number;
  mod: number;
  name: string;
}

/** A GetGameSettings result (present flag first): the mods, each id → its settings text; `null` for none sent. */
export function writeGameSettings(w: Writer, mods: ReadonlyMap<number, string | null> | null, cards?: readonly SyntheticCustomCard[]): void {
  w.bool(true).u8(1);
  for (let i = 0; i < BEFORE_MODS; i++) {
    if (i !== CARDS) w.int32(0);
    else if (!cards) w.bool(false);
    else
      w.bool(true).list(cards, (cw, c) => {
        cw.int32(c.id).bool(true).int32(1).string('what it does').int32(0).string('card.png').int32(c.mod).string(c.name);
        cw.int32(c.id).int32(0).int32(0).int32(0).int32(0);
      });
  }
  if (mods === null) w.bool(false);
  else
    w.bool(true).list([...mods], (ww, [id, xml]) => {
      ww.int32(id);
      if (xml === null) ww.bool(false);
      else ww.bool(true).int32(id).string(xml);
    });
  for (let i = 0; i < AFTER_MODS; i++) w.int32(0);
}

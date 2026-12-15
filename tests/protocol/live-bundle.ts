// A hand-written synthetic bundle carrying the classes the live board reads
// (LatestGameInfo → GameStanding → TerritoryStanding → Armies → SpecialUnit), in
// the same *shape* as war.app's generated readers and with TerritoryStanding
// fields read in the documented order: fog level, territory id, Armies, owner,
// then a trailing field. Armies is read as the client reads it: fogged, count,
// then (protocol ≥ 107) a byte count of special units, each dispatched on a
// byte tag (1 Commander, 2 Boss1, 6 CustomSpecialUnit) and ending with the
// shared unit fields GUID, owner — then built through its constructor. Every var, field name and value here is made up; nothing is
// taken from the real bundle. `writeLatestGameInfo` encodes a matching reply
// body with this project's own Writer.
import type { Writer } from '../../src/protocol/codec.js';
import { REQUIRED_HELPER_DEFS } from './mini-bundle.js';

/**
 * The LatestGameInfo reader: my own orders this turn (a list of GameOrder, read through a closure as the client
 * reads its first field), a number, the current standing, teammates' entered orders (a dict in-game id →
 * TeammateOrders, read through a closure as the client reads it), a number, then (#427) the last GameTurn
 * when present, then (#860) the previous turn's standing when present (the real reader reads it after the current one).
 */
export const LATEST_GAME_INFO_READER =
  'Lg.Ha=function(a,b,d){null==d&&(d=245);var e=new Lg;' +
  'e.k0=a.Ua()?P.ms(a,function(){return a.Ua()?Go.Ha(a,e,d):null}):null;e.k1=P.Ya(a);e.k2=a.Ua()?Gs.Ha(a,e,d):null;' +
  'e.k4=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return a.Ua()?Tq.Ha(a,e,d):null}):null;' +
  'e.k3=P.Ya(a);e.k5=a.Ua()?Gq.Ha(a,e,d):null;e.k6=a.Ua()?Gs.Ha(a,e,d):null;return e};';

export const LIVE_BUNDLE = [
  'var W={};',
  REQUIRED_HELPER_DEFS,
  'function Lg(){this.k1=0}function Gs(){}function Ts(){}function Pc(){}',
  'W["warlight.shared.LatestGameInfo"]=Lg;',
  LATEST_GAME_INFO_READER,
  // TeammateOrders: a stamp, the orders entered (a turn), the picks entered (distribution).
  'function Tq(){this.n1=0}',
  'W["warlight.shared.TeammateOrders"]=Tq;',
  'Tq.Ha=function(a,b,d){var e=new Tq;e.n1=P.Ya(a);' +
    'e.n2=a.Ua()?P.ms(a,function(){return a.Ua()?Go.Ha(a,e,d):null}):null;' +
    'e.n3=a.Ua()?P.ms(a,function(){return P.Ya(a)}):null;return e};',
  // GameOrder: a byte tag, the subclass's fields, then the base: player (in-game id), an optional result (an attack's:
  // ActualArmies, attackers killed, defenders killed — each an Armies — then IsAttack, IsSuccessful), an optional list
  // of standing updates.
  'function Go(){}function Gd(){}function Ga(){}function Gk(){}function Gr(){}function Gx(){}function Ge(){}',
  'W["warlight.shared.GameOrder"]=Go;',
  'Go.Ha=function(a,b,d){var e=a.bc();switch(e){case 1:return Ga.r(a,b,d);case 2:return Gd.r(a,b,d);' +
    'case 5:return Gr.r(a,b,d);case 9:return Gx.r(a,b,d);case 10:return Gk.r(a,b,d);case 14:return Gy.r(a,b,d);' +
    'case 15:return Gz.r(a,b,d);case 11:return Gl.r(a,b,d);case 12:return Gf.r(a,b,d);case 13:return Gg.r(a,b,d);' +
    'case 18:return Gb.r(a,b,d);case 20:return Gm.r(a,b,d);case 8:return Gn.r(a,b,d);case 22:return Ge.r(a,b,d);case 23:return Gu.r(a,b,d);case 25:return Gv.r(a,b,d);' +
    'default:throw Y.sa(new Pa("unknown order "+e))}};',
  // As the client's: the constructor sets every field first, in an order that is not the reader's, behind a flag of its own.
  'function Rs(a){this.r0=!1;this.r5=!1;this.r1=new Am;this.r3=new Am;this.r2=new Am;this.r4=!1;this.r9=a}W["warlight.shared.GameOrderAttackTransferResult"]=Rs;' +
    'Rs.mc=function(a){return new Rs(a)};Rs.Ha=function(a,b,d){var e=Rs.mc(b);e.r1=Am.Ha(a,e,d);e.r2=Am.Ha(a,e,d);e.r3=Am.Ha(a,e,d);e.r4=P.Yc(a);e.r5=P.Yc(a);return e};',
  'Go.base=function(a,b,d){b.o9=P.Ya(a);b.oa=a.Ua()?Rs.Ha(a,b,d):null;b.ob=a.Ua()?P.Sd(a,function(){return P.Ya(a)}):null};',
  'W["warlight.shared.GameOrderDeploy"]=Gd;',
  'Gd.r=function(a,b,d){b=new Gd;b.o1=P.Ya(a);b.o2=P.Yc(a);b.o3=P.Ya(a);Go.base(a,b,d);return b};',
  'W["warlight.shared.GameOrderAttackTransfer"]=Ga;',
  'Ga.r=function(a,b,d){b=new Ga;b.o1=P.Yc(a);b.o2=P.uq(a);b.o3=P.Yc(a);b.o4=P.Ya(a);b.o5=Am.Ha(a,b,d);' +
    'b.o6=P.Ya(a);Go.base(a,b,d);return b};',
  'W["warlight.shared.GameOrderPlayCardReinforcement"]=Gr;',
  'Gr.r=function(a,b,d){b=new Gr;b.o1=P.tL(a);Go.base(a,b,d);return b};',
  'W["warlight.shared.GameOrderPlayCardOrderPriority"]=Gk;',
  'Gk.r=function(a,b,d){b=new Gk;b.o1=P.tL(a);Go.base(a,b,d);return b};',
  'W["warlight.shared.GameOrderDiscard"]=Gx;',
  'Gx.r=function(a,b,d){b=new Gx;b.o1=P.tL(a);Go.base(a,b,d);return b};',
  'W["warlight.shared.GameOrderEvent"]=Ge;',
  // #860: GameOrderEvent in the real reader's shape — an optional dict, an optional list, the message, the metadata, the
  // mod id (optional), an optional list of GUIDs, an optional dict, the territory modifications (an optional list of
  // optional records), an optional list of ids, then the base.
  'Ge.r=function(a,b,d){b=new Ge;b.e0=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.Ya(a)}):null;' +
    'b.e1=a.Ua()?P.Sd(a,function(){return P.Ya(a)}):null;b.e2=P.wc(a);b.e3=P.wc(a);b.e4=a.Ua()?new Z(P.Ya(a)):new Z;' +
    'b.e5=a.Ua()?P.Sd(a,function(){return P.tL(a)}):null;b.e6=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.Ya(a)}):null;' +
    'b.e7=a.Ua()?P.Sd(a,function(){return a.Ua()?Tm.Ha(a,b,d):null}):null;b.e8=a.Ua()?P.Sd(a,function(){return P.Ya(a)}):null;' +
    'Go.base(a,b,d);return b};',
  // GameOrderCustom: an optional cost, the message, the metadata, an optional phase, the payload, then the base.
  'function Gu(){}W["warlight.shared.GameOrderCustom"]=Gu;' +
    'Gu.r=function(a,b,d){b=new Gu;b.u0=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.Ya(a)}):null;b.u1=P.wc(a);b.u2=P.wc(a);b.u3=a.Ua()?new Z(P.uq(a)):new Z;b.u4=P.wc(a);' +
    'Go.base(a,b,d);return b};',
  // GameOrderPlayCardCustom: the card's type, the line of text, the metadata, the payload, the phase, the card GUID, then the base.
  'function Gv(){}W["warlight.shared.GameOrderPlayCardCustom"]=Gv;' +
    'Gv.r=function(a,b,d){b=new Gv;b.v0=P.Ya(a);b.v1=P.wc(a);b.v2=P.wc(a);b.v3=P.wc(a);b.v4=P.uq(a);b.v5=P.tL(a);Go.base(a,b,d);return b};',
  // TerritoryModification: AddArmies, special units added (a list of optional SpecialUnit records), a dict, the GUIDs of
  // the special units removed (the client reads a set; decoded as a list), SetArmiesTo, SetOwner (each optional), a dict,
  // then the territory id.
  'function Tm(){}W["warlight.shared.TerritoryModification"]=Tm;Tm.Ha=function(a,b,d){var e=new Tm;' +
    'e.m0=a.Ua()?new Z(P.Ya(a)):new Z;e.m1=a.Ua()?P.Sd(a,function(){return a.Ua()?Su.Ha(a,e):null}):null;' +
    'e.m2=a.Ua()?P.ef(a,function(){return P.wc(a)},function(){return P.Ya(a)}):null;e.m3=a.Ua()?P.Sd(a,function(){return P.tL(a)}):null;' +
    'e.m4=a.Ua()?new Z(P.Ya(a)):new Z;e.m5=a.Ua()?new Z(P.Ya(a)):new Z;' +
    'e.m6=a.Ua()?P.ef(a,function(){return P.wc(a)},function(){return P.Ya(a)}):null;e.m7=P.Ya(a);return e};',
  // Card plays with targets, each its own fields, then the card GUID and the base: Gift (recipient, territory),
  // Airlift (an optional Armies, from, a legacy count, to), Blockade (territory); Order Delay has none.
  'function Gl(){}function Gf(){}function Gg(){}function Gb(){}',
  'W["warlight.shared.GameOrderPlayCardOrderDelay"]=Gl;',
  'Gl.r=function(a,b,d){b=new Gl;b.o1=P.tL(a);Go.base(a,b,d);return b};',
  'W["warlight.shared.GameOrderPlayCardAirlift"]=Gf;',
  'Gf.r=function(a,b,d){b=new Gf;b.o1=a.Ua()?Am.Ha(a,b,d):null;b.o2=P.Ya(a);b.o3=P.Ya(a);b.o4=P.Ya(a);' +
    'b.o5=P.tL(a);Go.base(a,b,d);return b};',
  'W["warlight.shared.GameOrderPlayCardGift"]=Gg;',
  'Gg.r=function(a,b,d){b=new Gg;b.o1=P.Ya(a);b.o2=P.Ya(a);b.o3=P.tL(a);Go.base(a,b,d);return b};',
  'W["warlight.shared.GameOrderPlayCardBlockade"]=Gb;',
  'Gb.r=function(a,b,d){b=new Gb;b.o1=P.Ya(a);b.o2=P.tL(a);Go.base(a,b,d);return b};',
  // Bomb (tag 20) and Emergency Blockade (`Abandon`, tag 8): the territory, the card GUID, the base.
  'function Gm(){}function Gn(){}',
  'W["warlight.shared.GameOrderPlayCardBomb"]=Gm;',
  'Gm.r=function(a,b,d){b=new Gm;b.o1=P.Ya(a);b.o2=P.tL(a);Go.base(a,b,d);return b};',
  'W["warlight.shared.GameOrderPlayCardAbandon"]=Gn;',
  'Gn.r=function(a,b,d){b=new Gn;b.o1=P.Ya(a);b.o2=P.tL(a);Go.base(a,b,d);return b};',
  // #427: GameTurn — the turn's orders (each optional), then its 0-based number.
  'function Gq(){}',
  'W["warlight.shared.GameTurn"]=Gq;',
  'Gq.Ha=function(a,b,d){var e=new Gq;e.t1=a.Ua()?P.Sd(a,function(){return a.Ua()?Go.Ha(a,e,d):null}):null;e.t2=P.Ya(a);return e};',
  // PLAN-TEAMS D3: the play orders an ActiveCard carries. Diplomacy reads its two players, Sanctions its
  // target, then the card GUID and the base (the player who played it).
  'function Gy(){}function Gz(){}function Ac(){}',
  'W["warlight.shared.GameOrderPlayCardDiplomacy"]=Gy;',
  'Gy.r=function(a,b,d){b=new Gy;b.o1=P.Ya(a);b.o2=P.Ya(a);b.o3=P.tL(a);Go.base(a,b,d);return b};',
  'W["warlight.shared.GameOrderPlayCardSanctions"]=Gz;',
  'Gz.r=function(a,b,d){b=new Gz;b.o1=P.Ya(a);b.o3=P.tL(a);Go.base(a,b,d);return b};',
  // ActiveCard: the play order that started it (optional), then ExpiresAfterTurn.
  'W["warlight.shared.ActiveCard"]=Ac;',
  'Ac.Ha=function(a,b,d){var e=new Ac;e.x1=a.Ua()?Go.Ha(a,e,d):null;e.x2=P.Ya(a);return e};',
  'W["warlight.shared.GameStanding"]=Gs;',
  'Gs.Ha=function(a,b,d){var e=new Gs;' +
    'e.q1=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return Pc.Ha(a,e,d)}):null;' +
    'e.q2=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return a.Ua()?Ts.Ha(a,e,d):null}):null;' +
    'e.q3=a.Ua()?P.Sd(a,function(){return Ac.Ha(a,e,d)}):null;' +
    // Commerce: player → resource type → amount (1 is gold).
    'e.q4=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.ef(a,function(){return P.Ya(a)},function(){return P.Ya(a)})}):null;return e};',
  // Per-player data keyed by in-game id (an unregistered class, as in the client),
  // holding the player's cards: a dict GUID → card instance.
  'Pc.Ha=function(a,b,d){var e=new Pc;e.z1=P.Ya(a);' +
    'e.z2=a.Ua()?P.ef(a,function(){return P.tL(a)},function(){return a.Ua()?Cd.Ha(a,e,d):null}):null;return e};',
  'function Cd(){}function Rc(){}function Nc(){}',
  'W["warlight.shared.CardInstance"]=Cd;',
  'Cd.Ha=function(a,b,d){switch(P.uq(a)){case 1:return Rc.Ha(a,b,d);case 2:return Nc.Ha(a,b,d);' +
    'default:throw Y.sa(new Pa("unknown card instance tag"))}};',
  'W["warlight.shared.ReinforcementCardInstance"]=Rc;',
  'Rc.Ha=function(a,b,d){var e=new Rc;e.c1=P.tL(a);e.c2=P.Ya(a);e.c3=P.Ya(a);return e};',
  'W["warlight.shared.NoParameterCardInstance"]=Nc;',
  'Nc.Ha=function(a,b,d){var e=new Nc;e.c1=P.tL(a);e.c2=P.Ya(a);return e};',
  'W["warlight.shared.TerritoryStanding"]=Ts;',
  'Ts.Ha=function(a,b,d){var e=new Ts;e.f1=P.Ya(a);e.f2=P.Ya(a);e.f3=Am.Ha(a,e,d);e.f4=P.Ya(a);' +
    // f6: the structures, type → count.
    'e.f5=a.Ua()?P.Ya(a):null;e.f6=a.Ua()?P.ef(a,function(){return P.wc(a)},function(){return P.Ya(a)}):null;return e};',
  'W["warlight.shared.Armies"]=Am;',
  'Am.Ha=function(a,b,d){null==d&&(d=0);return Am.r(a,d)};' +
    'Am.r=function(a,b){null==b&&(b=0);var d=P.Yc(a),e=P.Ya(a);if(107>b)var f=null;else f=P.uq(a),' +
    'f=0==f?null:E.Sa(E.Za(E.Range(0,f),function(){return Su.Ha(a,null,b)}));return new Am(e,f,d)};',
  'function Am(a,b,d){null==d&&(d=!1);null==a&&(a=0);this.g1=!1;this.g2=0;this.g1=d;this.g2=a;' +
    'this.g3=null!=b&&0==b.length?null:b}',
  'function Su(){}function Cm(){}function Bs(){}function Cu(){}',
  'W["warlight.shared.SpecialUnit"]=Su;',
  'Su.Ha=function(a,b){return Su.k(a,b)};' +
    'Su.k=function(a,b){var d=a.bc();switch(d){case 1:return Cm.r(a,b);case 2:return Bs.r(a,b);' +
    'case 6:return Cu.r(a,b);default:throw Y.sa(new Pa("Unexpected token "+d));}};' +
    'Su.E=function(a,b){b.u1=P.tL(a);b.u2=P.Ya(a)};',
  'W["warlight.shared.Commander"]=Cm;',
  'Cm.r=function(a,b){b=Cm.mc(b);Su.E(a,b);return b};Cm.mc=function(){return new Cm};',
  'W["warlight.shared.Boss1"]=Bs;',
  'Bs.r=function(a,b){b=Bs.mc(b);b.h1=P.Ya(a);Su.E(a,b);return b};Bs.mc=function(){return new Bs};',
  'W["warlight.shared.CustomSpecialUnit"]=Cu;',
  'Cu.r=function(a,b){b=Cu.mc(b);b.h1=a.Ua()?new Z(P.Ya(a)):new Z;b.h2=P.wc(a);Su.E(a,b);return b};' +
    'Cu.mc=function(){return new Cu};',
].join('\n');

/** A synthetic special unit: a made-up GUID and an in-game owner id. */
export type SyntheticUnit =
  | { kind: 'commander'; id: string; owner: number }
  | { kind: 'boss'; id: string; owner: number; health: number }
  /** #860: a custom unit's optional Health (its first field, as the client reads it) and its metadata text (JSON: Name, ModID, …). */
  | { kind: 'custom'; id: string; owner: number; health: number | null; name: string };

function writeUnit(w: Writer, u: SyntheticUnit): void {
  if (u.kind === 'commander') w.u8(1);
  else if (u.kind === 'boss') w.u8(2).int32(u.health);
  else {
    w.u8(6).bool(u.health !== null);
    if (u.health !== null) w.int32(u.health);
    w.string(u.name);
  }
  w.guid(u.id).int32(u.owner);
}

/** A synthetic card instance: a made-up GUID, the card type id and, for Reinforcement, its armies. */
export interface SyntheticCard {
  id: string;
  type: number;
  armies?: number;
}

export interface SyntheticTerritory {
  id: number;
  /** 1 visible, 2 owner only, 4 fogged. */
  fogLevel: number;
  /** In-game player id, 0 neutral, -2 pickable, -1 hidden. */
  owner: number;
  armies: number;
  fogged?: boolean;
  /** Special units on the territory (commanders, bosses), none by default. */
  units?: readonly SyntheticUnit[];
  /** Its structures: type (`1` a city, `c|<mod>|<name>` a mod's) → count. */
  structures?: Readonly<Record<string, number>>;
}

/** One order a teammate entered, as the synthetic bundle's GameOrder classes read it. */
export type SyntheticOrder =
  | { kind: 'deploy'; territory: number; armies: number; free?: boolean }
  | {
      kind: 'move';
      from: number;
      to: number;
      armies: number;
      /** 1 Attack, 2 Transfer, 3 AttackTransfer (the default). */
      mode?: number;
      percent?: boolean;
      attackTeammates?: boolean;
      units?: readonly SyntheticUnit[];
      /** The move's result, as the resolved turn carries it: whether it attacked and succeeded, the armies it moved. */
      result?: { attack: boolean; success: boolean; actual?: number; killed?: [attackers: number, defenders: number] };
    }
  | { kind: 'card'; tag: 5 | 10 | 11; card: string }
  /** Gift (13): the recipient's in-game id, then the territory. Sanctions (15): the sanctioned player's in-game id. Blockade (18), Bomb (20), Emergency Blockade (8): the territory. */
  | { kind: 'card'; tag: 13 | 15 | 18 | 20 | 8; card: string; ints: readonly number[] }
  /** Airlift (12): the armies (and units), from, to. */
  | { kind: 'card'; tag: 12; card: string; from: number; to: number; armies: number; units?: readonly SyntheticUnit[] }
  | { kind: 'discard'; card: string }
  /** A mod's order (tag 23): its line of text and the payload the mod reads. */
  | { kind: 'custom'; message: string; payload: string; gold?: number; phase?: number }
  /** A play of a mod's card (tag 25). */
  | { kind: 'custom-card'; card: string; type: number; message: string; payload: string; phase: number }
  /**
   * An event (tag 22): a message (none by default), the mod that posted it, and territory changes (#860). Its player is
   * the base's, as for any order.
   */
  | { kind: 'event'; message?: string | null; mod?: number; changes?: readonly SyntheticTerritoryChange[] };

/** One territory change an event carries (#860): each figure optional. */
export interface SyntheticTerritoryChange {
  territory: number;
  addArmies?: number;
  setArmiesTo?: number;
  setOwner?: number;
  /** Special units put on the territory (`null`: an empty slot in the list). */
  addUnits?: readonly (SyntheticUnit | null)[];
  /** The GUIDs of special units taken off it. */
  removeUnits?: readonly string[];
}

const optInt = (w: Writer, n: number | undefined) => (n === undefined ? w.bool(false) : w.bool(true).int32(n));

/** A teammate's entry in LatestGameInfo's teammate orders: orders (a turn) and/or picks (distribution). */
export interface SyntheticTeammateOrders {
  stamp?: number;
  /** `null` (or absent): none sent. */
  orders?: readonly SyntheticOrder[] | null;
  picks?: readonly number[] | null;
}

export function writeOrder(w: Writer, o: SyntheticOrder, player: number): void {
  if (o.kind === 'event') {
    w.u8(22).bool(false).bool(false).string(o.message ?? null).string(null);
    optInt(w, o.mod).bool(false).bool(false);
    if (!o.changes) w.bool(false);
    else
      w.bool(true).list(o.changes, (cw, c) => {
        cw.bool(true);
        optInt(cw, c.addArmies);
        if (!c.addUnits) cw.bool(false);
        else
          cw.bool(true).list(c.addUnits, (uw, u) => {
            if (u === null) uw.bool(false);
            else writeUnit(uw.bool(true), u);
          });
        cw.bool(false);
        if (!c.removeUnits) cw.bool(false);
        else cw.bool(true).list(c.removeUnits, (gw, g) => gw.guid(g));
        optInt(cw, c.setArmiesTo);
        optInt(cw, c.setOwner).bool(false).int32(c.territory);
      });
    w.bool(false);
  } else if (o.kind === 'custom') {
    w.u8(23).bool(o.gold !== undefined);
    if (o.gold !== undefined) w.list([o.gold], (gw, g) => gw.int32(1).int32(g));
    w.string(o.message).string('{"ModID":1}').bool(o.phase !== undefined);
    if (o.phase !== undefined) w.u8(o.phase);
    w.string(o.payload);
  } else if (o.kind === 'custom-card') w.u8(25).int32(o.type).string(o.message).string(null).string(o.payload).u8(o.phase).guid(o.card);
  else if (o.kind === 'deploy') w.u8(2).int32(o.territory).bool(o.free ?? false).int32(o.armies);
  else if (o.kind === 'move') {
    const units = o.units ?? [];
    w.u8(1).bool(o.attackTeammates ?? false).u8(o.mode ?? 3).bool(o.percent ?? false).int32(o.from);
    w.bool(false).int32(o.armies).u8(units.length);
    for (const u of units) writeUnit(w, u);
    w.int32(o.to);
  } else if (o.kind === 'card') {
    w.u8(o.tag);
    if (o.tag === 12) {
      const units = o.units ?? [];
      w.bool(true).bool(false).int32(o.armies).u8(units.length);
      for (const u of units) writeUnit(w, u);
      w.int32(o.from).int32(0).int32(o.to);
    } else if (o.tag === 13 || o.tag === 15 || o.tag === 18 || o.tag === 20 || o.tag === 8) for (const n of o.ints) w.int32(n);
    w.guid(o.card);
  }
  else w.u8(9).guid(o.card);
  w.int32(player);
  const result = o.kind === 'move' ? o.result : undefined;
  if (!result) w.bool(false);
  else {
    const armies = (n: number) => w.bool(false).int32(n).u8(0);
    w.bool(true);
    armies(result.actual ?? (o.kind === 'move' ? o.armies : 0));
    for (const n of result.killed ?? [1, 1]) armies(n);
    w.bool(result.attack).bool(result.success);
  }
  w.bool(false);
}

/**
 * A card in effect (PLAN-TEAMS D3): the play order that started it — Diplomacy between two in-game ids, or
 * Sanctions on one — played by `by`, and the raw ExpiresAfterTurn.
 */
export type SyntheticActiveCard =
  | { card: 'Diplomacy'; players: [number, number]; by: number; guid: string; expiresAfterTurn: number }
  | { card: 'Sanctions'; target: number; by: number; guid: string; expiresAfterTurn: number };

/** One territory standing entry (its key, then the standing). */
function writeTerritory(ww: Writer, t: SyntheticTerritory): void {
  ww.int32(t.id).bool(true).int32(t.fogLevel).int32(t.id).bool(t.fogged ?? false).int32(t.armies);
  const units = t.units ?? [];
  ww.u8(units.length);
  for (const u of units) writeUnit(ww, u);
  ww.int32(t.owner).bool(false).bool(t.structures !== undefined);
  if (t.structures) ww.list(Object.entries(t.structures), (sw, [k, n]) => sw.string(k).int32(n));
}

/** The result of GetLatestGameInfo (present flag first), as the synthetic bundle reads it. */
export function writeLatestGameInfo(
  w: Writer,
  territories: readonly SyntheticTerritory[] | null,
  playerIds: readonly number[] = [],
  hands: Readonly<Record<number, readonly SyntheticCard[]>> = {},
  teammateOrders?: Readonly<Record<number, SyntheticTeammateOrders | null>>,
  activeCards?: readonly SyntheticActiveCard[],
  lastTurn?: SyntheticTurn,
  /** My own orders this turn (LatestGameInfo's first field): `null` or absent, none sent. */
  myOrders?: { player: number; orders: readonly SyntheticOrder[] } | null,
  /** #860: the previous turn's standing (its territories only); absent, none sent. */
  previous?: readonly SyntheticTerritory[],
  /** Commerce: each player's gold, by in-game id. */
  gold?: Readonly<Record<number, number>>,
): void {
  w.bool(true);
  if (!myOrders) w.bool(false);
  else
    w.bool(true).list(myOrders.orders, (ow, o) => {
      ow.bool(true);
      writeOrder(ow, o, myOrders.player);
    });
  w.int32(1);
  if (territories === null) {
    w.bool(false);
  } else {
    w.bool(true);
    w.bool(true).list(playerIds, (ww, id) => {
      ww.int32(id).int32(0);
      const hand = hands[id];
      if (!hand) {
        ww.bool(false);
        return;
      }
      ww.bool(true).list(hand, (cw, c) => {
        cw.guid(c.id).bool(true);
        // ReinforcementCardInstance reads tc (armies) in its subclass, THEN the base reads Gb (type):
        // the live wire carries armies before the type, so the decoded integer fields are [armies, type].
        if (c.armies !== undefined) cw.u8(1).guid(c.id).int32(c.armies).int32(c.type);
        else cw.u8(2).guid(c.id).int32(c.type);
      });
    });
    w.bool(true).list(territories, (ww, t) => writeTerritory(ww, t));
    if (activeCards === undefined) w.bool(false);
    else
      w.bool(true).list(activeCards, (aw, c) => {
        aw.bool(true);
        if (c.card === 'Diplomacy') aw.u8(14).int32(c.players[0]).int32(c.players[1]);
        else aw.u8(15).int32(c.target);
        aw.guid(c.guid).int32(c.by).bool(false).bool(false);
        aw.int32(c.expiresAfterTurn);
      });
    w.bool(gold !== undefined);
    if (gold) w.list(Object.entries(gold), (gw, [id, n]) => gw.int32(Number(id)).list([n], (rw, amount) => rw.int32(1).int32(amount)));
  }
  if (teammateOrders === undefined) w.bool(false);
  else {
    w.bool(true).list(Object.entries(teammateOrders), (ww, [key, t]) => {
      const id = Number(key);
      ww.int32(id);
      if (t === null) {
        ww.bool(false);
        return;
      }
      ww.bool(true).int32(t.stamp ?? 1);
      if (t.orders === undefined || t.orders === null) ww.bool(false);
      else
        ww.bool(true).list(t.orders, (ow, o) => {
          ow.bool(true);
          writeOrder(ow, o, id);
        });
      if (t.picks === undefined || t.picks === null) ww.bool(false);
      else ww.bool(true).list(t.picks, (pw, n) => pw.int32(n));
    });
  }
  w.int32(2);
  if (lastTurn === undefined) w.bool(false);
  else {
    w.bool(true).bool(true).list(lastTurn.orders, (ow, { player, order }) => {
      ow.bool(true);
      writeOrder(ow, order, player);
    });
    w.int32(lastTurn.index);
  }
  if (previous === undefined) w.bool(false);
  else {
    w.bool(true).bool(false);
    w.bool(true).list(previous, (ww, t) => writeTerritory(ww, t));
    w.bool(false).bool(false);
  }
}

/** #427: the last GameTurn a LatestGameInfo carries: its orders (each with its player's in-game id) and 0-based number. */
export interface SyntheticTurn {
  index: number;
  orders: readonly { player: number; order: SyntheticOrder }[];
}

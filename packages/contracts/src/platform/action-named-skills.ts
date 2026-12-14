import type { ExactActionReference } from "./actions.js";
import type { SkillRef, SkillSelection } from "../services/agent-definitions.js";

// The two Host-written call context fields that carry Skills the person named (specs/capability-pack/contract-design.md §2.3); the
// fields themselves, and who writes them, are on `ActionCallContext.named_skills` and `skill_round`. Re-exported by `platform/actions`.

/** Skills the person named, bound to the one action call the Host delivered them to. */
export interface ActionNamedSkills {
  /** The installation and the exact own action the Host bound them to; any other call never sees them. */
  readonly install_id: string;
  readonly action: ExactActionReference;
  /** `page`: the installation's own page named them in the route's envelope; `host`: the Host's delegation call handed them on. */
  readonly from: "page" | "host";
  /** Each plugin UUID and Skill ID carries the installation snapshot selected for this call. */
  readonly refs: readonly SkillSelection[];
}

/** Who a round's Skill reads are for (`ActionCallContext.skill_round`). */
export interface ActionSkillRound {
  /** Host only. Bind a successful read to its exact selection and settings when the current tool must deliver it in pages.
   * The check neither invokes another action nor grants access. It never goes to a plugin or a model. */
  readonly hold_read?: (assertCurrent: () => void) => void;
  /**
   * Who the round's Skill reads are for: `assistant`, a plugin's declared scene (its Manifest's `memory_scene`), or `agent` for a plugin Agent
   * round with none (BL-b44-coding-scene-enum). Omitted on the person's own protected settings preview (`audience: "user"`), which
   * sees every Skill in one snapshot without listing first.
   */
  readonly consumer?: string;
  /** The round's frozen list of Skills the person named: a `manual` Skill outside it is `not_named`. */
  readonly named: readonly SkillSelection[];
  /**
   * The Skills the round's role works with (`AgentRoleDeclaration.skills`, `CharacterRoleContent.skills`), frozen at its start. The round
   * reads one of its own choice whatever its `applies_to` or default state, within `auto_chars`; one the person turned off is `off`.
   */
  readonly assembled?: readonly SkillRef[];
  /** `local`: a local Agent engine runs the round, so a `native_only` Skill may be read. */
  readonly engine?: "builtin" | "local";
  /**
   * The round these reads belong to, as its owner numbers it. Only a call that carries it is a round's own pick: the catalog adds up
   * the `auto` Skills the person did not name against `auto_chars` (from the first that does not fit, every new one is `over_limit`)
   * and records each as used. A read
   * without it (the freeze of the named list, the person's preview) counts and records nothing.
   */
  readonly round?: string;
  /**
   * The text budget, in code points, of the `auto` Skill bodies this round reads of its own choice: `skillAutoChars` of the round's
   * model context window, written by the round's own client once the model is frozen (user decision D-15), counted on the body as
   * the model receives it. Absent on a round that carries `round`: the round reads no `auto` Skill of its own choice (fail closed);
   * the ones the person named are not counted and still open.
   */
  readonly auto_chars?: number;
  /** `false`: the person asked for this round without automatic Skills, so an `auto` Skill outside `named` is `not_named`. */
  readonly auto?: false;
}

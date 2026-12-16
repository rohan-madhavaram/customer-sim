/** Shapes of the static JSON in public/demo-data/. Types only, so the browser can import them. */

export interface Count {
  pass: number;
  total: number; // runs where it applied
}

export interface Agreed {
  agreed: number;
  compared: number;
}

export interface DemoBatch {
  id: string;
  role: string;
  runs: number;
  judge_version: string[];
  agent_prompt: string[];
  tools: string[];
  code: string[];
  agent_model: string[];
  customer_model: string[];
  customer_prompt: Record<string, string>; // by scenario
  scenario: Record<string, string>; // scenario file hash, by scenario
  differs: string[]; // parts that differ from the main baseline batch
}

export interface DemoScenario {
  id: string;
  label: string;
  batch: string;
  criteria: Record<string, Count>;
  questions: Record<string, Count>;
  checks: Count; // runs passing every code check
  agent_chars: number;
  runs: { key: string; number: number; failed: string[] }[];
}

export interface DemoSet {
  id: string;
  name: string;
  criteria: Record<string, Count>;
  questions: Record<string, Count>;
  checks: Count;
  agent_chars: number;
  notes: Record<string, string>; // a plain line for every rate below 100%, keyed by rule id, question id or "checks"
  scenarios: DemoScenario[];
}

export interface DemoVerdict {
  id: string;
  title: string;
  verdict: "pass" | "fail" | "not_applicable";
  quotes: { text: string; reason?: string }[];
  reason: string;
  decided_by: string;
}

export interface DemoRun {
  key: string;
  scenario_id: string;
  run_number: number;
  batch: string;
  end_reason: string;
  transcript: { turn: number; speaker: "customer" | "agent"; text: string }[];
  tool_calls: { turn: number; name: string; input: unknown; output: unknown; is_error: boolean }[];
  verdicts: DemoVerdict[];
  checks: { description: string; passed: boolean; actual: string }[];
}

export interface PlantedCase {
  id: string;
  tests: string;
  has_error: boolean;
  description: string;
  matched: number;
  runs: number;
  misses: string[];
}

export interface Change {
  label: string;
  before: Count;
  after: Count;
}

export interface DemoIndex {
  description: string;
  headline: { id: string; label: string; value: string; detail: string; before?: Count; after?: Count }[];
  conversations: number;
  criteria: { id: string; title: string; rule: string }[];
  questions: { id: string; title: string }[];
  sets: DemoSet[];
  batches: DemoBatch[];
  calibration: {
    rubric_changes: string[]; // criteria that differ from the rubric the labels were made under
    judge_version: string;
    transcripts: number;
    agreed: number;
    compared: number;
    per_criterion: { id: string; agreed: number; compared: number }[];
    disagreements: string[];
    later: { judge_version: string; agreed: number; compared: number };
  };
  human_check: {
    judge_version: string;
    conversations: number;
    not_blind: number; // conversations whose verdict the grader already knew
    result: null | {
      overall: Agreed;
      blind_only: Agreed;
      per_criterion: (Agreed & { id: string; human_fails: number })[];
      disagreements: string[];
    };
    // The labeller's review of each disagreement. The raw figure above is never changed by it.
    review: null | { date: string; judge_right: number; of: number; rulings: { conversation: number; criterion: string; who_was_right: "judge" | "human"; wrong_criterion?: boolean; scenario?: string; run?: number; summary: string }[]; rubric_since: string };
  };
  planted: {
    judge_version: string;
    matched: number;
    runs: number;
    caught: number;
    error_runs: number;
    false_alarms: number;
    correct_runs: number;
    matched_now: number; // against the expected answers as they are today
    cases: PlantedCase[];
  };
  limits_key: string[]; // the few shown first
  limits: string[]; // the rest, collapsed
  policy_fix: { criterion: string; dates: string; before: Count; between: Count; after: Count };
  self_repair: {
    run: string;
    judge_version: string;
    orchestrator_model: string;
    criterion: string;
    target_scenario: string;
    rounds: number;
    kept: number;
    hypothesis: string;
    fault_diff: string;
    fix_diff: string;
    target: Change;
    main: Change[]; // every judge criterion, all main scenarios
    heldout: Change[];
    other_changes: Change[]; // code checks whose pass count moved
    length: { label: string; before: number; after: number; percent: number }[];
    original_line_chars: number;
  };
}

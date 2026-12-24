import Big from 'big.js';

/*
 * Rules of approval workflows. A step is { key, name, stageNo, position, roleId, userId, minimumAmount, isMandatory }: either a role
 * or a person decides it. Steps of one stage run at the same time, stages one after another.
 * The plan of a draft has the same steps; `sourceKey` is the key of the step in the workflow it came from, or null when it was added.
 */

export const SUBJECT_KINDS = ['offer', 'activation', 'amendment', 'renewal', 'termination'];
export const MOST_STEPS = 20;

/**
 * The closest active workflow: for this kind and type, for this type, for this kind, for everything.
 * Activating a contract needs approval only where a workflow was made for that very purpose. The general ones do not count.
 */
export function chooseWorkflow(workflows, { subjectKind, contractTypeId }) {
  const find = (kind, type) => workflows.find((w) => w.subjectKind === kind && w.contractTypeId === type);
  if (subjectKind === 'activation') return find(subjectKind, contractTypeId) ?? find(subjectKind, null);
  return find(subjectKind, contractTypeId) ?? find(null, contractTypeId) ?? find(subjectKind, null) ?? find(null, null);
}

/** Steps by stage, in their order. */
export const inStages = (steps) => [...Map.groupBy([...steps].sort((a, b) => a.stageNo - b.stageNo || a.position - b.position), (s) => s.stageNo).values()];
/** The same steps with stages and positions counted from 1, without gaps. */
export const numbered = (stages) => stages.filter((s) => s.length).flatMap((stage, i) => stage.map((step, j) => ({ ...step, stageNo: i + 1, position: j + 1 })));

export const isNeeded = ({ minimumAmount }, amount) => minimumAmount === null || new Big(minimumAmount).lte(amount);
export const stepsFor = (steps, amount) => numbered(inStages(steps.filter((s) => isNeeded(s, amount))));

/** What is wrong with the steps on their own. */
export function checkSteps(steps) {
  if (!steps.length) return ['empty'];
  return [...(steps.length > MOST_STEPS ? ['too_many'] : []), ...(steps.every((s) => s.minimumAmount !== null) ? ['only_minimum'] : [])];
}

/**
 * Whether every step can get a person of its own.
 * @param {number[][]} people for each step, who could decide it
 */
export function canStaff(people) {
  const stepOf = new Map();
  const place = (step, tried) => people[step].some((person) => {
    if (tried.has(person)) return false;
    tried.add(person);
    if (stepOf.has(person) && !place(stepOf.get(person), tried)) return false;
    stepOf.set(person, step);
    return true;
  });
  return people.every((_, step) => place(step, new Set()));
}

const sameAmount = (a, b) => (a === null || b === null ? a === b : new Big(a).eq(b));
/** The same person or role from the same amount on. */
const isSame = (a, b) => (a.roleId ?? null) === (b.roleId ?? null) && (a.userId ?? null) === (b.userId ?? null) && sameAmount(a.minimumAmount, b.minimumAmount);

/** Whether a plan has every mandatory step of the workflow, unchanged and in the same order. Other steps may stand between them. */
export function comparePlan(plan, workflowSteps) {
  const bySource = new Map(plan.filter((s) => s.sourceKey !== null).map((s) => [s.sourceKey, s]));
  const must = workflowSteps.filter((s) => s.isMandatory).map((step) => ({ step, own: bySource.get(step.key) }));
  if (must.some(({ step, own }) => !own || !isSame(step, own))) return false;
  return must.every((a, i) => must.slice(i + 1).every((b) => Math.sign(a.step.stageNo - b.step.stageNo) === Math.sign(a.own.stageNo - b.own.stageNo)));
}

/** A plan for the workflow of now: its mandatory steps, with the optional and added steps of the plan where they stood between them. */
export function updatePlan(plan, workflowSteps) {
  const current = new Map(workflowSteps.map((s) => [s.key, s]));
  const stages = inStages(workflowSteps.filter((s) => s.isMandatory)).map((stage) => stage.map(({ key, ...step }) => ({ ...step, sourceKey: key })));
  let at = -1;
  for (const old of inStages(plan)) {
    const stays = old.filter((s) => !s.isMandatory && !current.get(s.sourceKey)?.isMandatory);
    const anchor = Math.max(...old.map((s) => stages.findIndex((stage) => stage.some((m) => m.isMandatory && m.sourceKey === s.sourceKey && s.sourceKey !== null))));
    if (anchor >= 0) {
      stages[anchor].push(...stays);
      at = Math.max(at, anchor);
    } else if (stays.length) {
      stages.splice(at + 1, 0, stays);
      at += 1;
    }
  }
  return numbered(stages);
}

/** The longest run of steps that kept their order. The mandatory ones are always in it, because they cannot be moved. */
function unmoved(plan, steps) {
  const keys = steps.map((s) => s.key);
  const fixed = new Set(steps.filter((s) => s.isMandatory).map((s) => s.key));
  const all = plan.map((s) => s.sourceKey);
  // What passed a mandatory step has moved, whatever else kept its place.
  const ownKeys = all.filter((key, i) => fixed.has(key) || all.every((other, j) => !fixed.has(other) || (j < i) === (keys.indexOf(other) < keys.indexOf(key))));
  const best = ownKeys.map(() => []);
  ownKeys.forEach((key, i) => {
    for (let j = 0; j < i; j++) if (keys.indexOf(ownKeys[j]) < keys.indexOf(key) && best[j].length > best[i].length) best[i] = best[j];
    best[i] = [...best[i], key];
  });
  return best.reduce((a, b) => (b.length > a.length ? b : a), []);
}

const shape = (steps, own) => JSON.stringify(inStages(steps).map((stage) => stage
  .map((s) => [s[own], s.name, s.roleId ?? null, s.userId ?? null, s.minimumAmount === null ? null : new Big(s.minimumAmount).toString()].join('\n')).sort()));
/** Whether two plans have the same steps, for the same people, in the same order. */
export const isSamePlan = (a, b) => shape(a, 'sourceKey') === shape(b, 'sourceKey');
/** Whether a plan is just the workflow, so that it need not be kept. */
export const isStandard = (plan, workflowSteps) => shape(plan, 'sourceKey') === shape(workflowSteps, 'key');

/** What someone changed: steps added, removed, changed or moved. A mandatory step never counts as moved, because it cannot be. */
export function differences(plan, workflowSteps) {
  const byKey = new Map(workflowSteps.map((s) => [s.key, s]));
  const known = inStages(plan).flat().filter((s) => byKey.has(s.sourceKey));
  const own = new Map(known.map((s) => [s.sourceKey, s]));
  const kept = unmoved(known, inStages(workflowSteps).flat());
  // Beside another step before and after it, or no longer.
  const besides = (steps, step, keyOf) => steps.filter((s) => s !== step && s.stageNo === step.stageNo && own.has(keyOf(s)) && byKey.has(keyOf(s))).map(keyOf).sort().join();
  const hasMoved = (s) => !kept.includes(s.sourceKey) || besides(plan, s, (x) => x.sourceKey) !== besides(workflowSteps, byKey.get(s.sourceKey), (x) => x.key);
  return [
    ...workflowSteps.filter((s) => !own.has(s.key)).map((s) => ({ name: s.name, what: 'removed' })),
    ...inStages(plan).flat().flatMap((s) => {
      const from = byKey.get(s.sourceKey);
      if (!from) return [{ name: s.name, what: 'added' }];
      if (!isSame(from, s) || from.name !== s.name) return [{ name: s.name, what: 'changed' }];
      return !from.isMandatory && hasMoved(s) ? [{ name: s.name, what: 'moved' }] : [];
    }),
  ];
}

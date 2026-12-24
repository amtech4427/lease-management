import { describe, expect, it } from 'vitest';
import { canStaff, checkSteps, chooseWorkflow, comparePlan, differences, inStages, isStandard, stepsFor, updatePlan } from '../../src/rules/workflow.js';

/** `A1!` is step A in stage 1, mandatory; a number after `>` is its minimum amount. */
const steps = (text) => text.split(' ').filter(Boolean).map((part, position) => {
  const [, key, stage, must, minimum] = /^([A-Z])(\d+)(!?)(?:>(\d+))?$/.exec(part);
  return { key, name: key, stageNo: Number(stage), position, roleId: key.charCodeAt(0), userId: null, isMandatory: Boolean(must), minimumAmount: minimum ?? null };
});
/** Lower case is a step added to the plan. */
const plan = (text) => steps(text.toUpperCase()).map((s, i) => ({ ...s, sourceKey: /[a-z]/.test(text.split(' ')[i][0]) ? null : s.key }));
const show = (list) => inStages(list).map((stage) => stage.map((s) => (s.sourceKey === null ? s.name.toLowerCase() : s.name)).join('+')).join(' ');

describe('which workflow applies', () => {
  const all = [{ id: 1, subjectKind: null, contractTypeId: null }, { id: 2, subjectKind: 'offer', contractTypeId: null }, { id: 3, subjectKind: null, contractTypeId: 7 }, { id: 4, subjectKind: 'offer', contractTypeId: 7 }];
  it('takes the closest: kind and type, then type, then kind, then any', () => {
    const pick = (list, subjectKind, contractTypeId) => chooseWorkflow(list, { subjectKind, contractTypeId })?.id;
    expect(pick(all, 'offer', 7)).toBe(4);
    expect(pick(all, 'renewal', 7)).toBe(3);
    expect(pick(all.slice(0, 3), 'offer', 7)).toBe(3);
    expect(pick(all, 'offer', 8)).toBe(2);
    expect(pick(all, 'amendment', 8)).toBe(1);
    expect(pick([], 'offer', 7)).toBeUndefined();
  });
});

describe('steps', () => {
  it('are grouped into stages without gaps', () => expect(show(steps('B3 A1 C3'))).toBe('A B+C'));
  it('apply from their minimum amount on, compared exactly', () => {
    const list = steps('A1 B2>1000');
    expect(show(stepsFor(list, '999.9999'))).toBe('A');
    expect(show(stepsFor(list, '1000.0000'))).toBe('A B');
    expect(show(stepsFor(steps('A1 B2>9007199254740993'), '9007199254740992'))).toBe('A');
  });
  it('must cover small amounts, and be 20 at most', () => {
    expect(checkSteps([])).toEqual(['empty']);
    expect(checkSteps(steps('A1>5 B2>9'))).toEqual(['only_minimum']);
    expect(checkSteps(steps('A1 B2>9'))).toEqual([]);
    expect(checkSteps(Array.from({ length: 21 }, () => steps('A1')[0]))).toEqual(['too_many']);
  });
  it('each get a person of their own', () => {
    expect(canStaff([[1, 2], [1]])).toBe(true);
    expect(canStaff([[1], [1]])).toBe(false);
    expect(canStaff([[1, 2], [2, 3], [1]])).toBe(true);
    expect(canStaff([[]])).toBe(false);
  });
});

describe('a changed plan', () => {
  const standard = steps('A1! B2 C3!');
  const fits = (text, list = standard) => comparePlan(plan(text), list);
  it('may lose, change and move optional steps, and add others', () => {
    for (const text of ['A1! B2 C3!', 'A1! C2!', 'A1! d2 C3!', 'd1 A2! C3! B4', 'A1! B1 C2!', 'A1! d1 C2! d2']) expect(fits(text), text).toBe(true);
  });
  it('keeps every mandatory step as it is, in its order', () => {
    for (const text of ['A1! B2', 'C1! A2!', 'A1! C1!', 'A1!>5 C2!', '']) expect(fits(text), text).toBe(false);
    expect(comparePlan(plan('A1! C2!').map((s) => ({ ...s, roleId: 1 })), standard)).toBe(false);
    expect(comparePlan(plan('A1! C2!').map((s) => ({ ...s, roleId: null, userId: s.roleId })), standard)).toBe(false);
    // Side by side in the workflow, so side by side in the plan.
    expect(fits('A1! B1! C2!', steps('A1! B1! C2!'))).toBe(true);
    expect(fits('A1! B2! C3!', steps('A1! B1! C2!'))).toBe(false);
  });
  it('compares amounts by value', () => expect(comparePlan(plan('A1!>5').map((s) => ({ ...s, minimumAmount: '5.0000' })), steps('A1!>5'))).toBe(true));

  it('takes over a new workflow and keeps what was added', () => {
    const next = (text, list) => { const out = updatePlan(plan(text), steps(list)); expect(comparePlan(out, steps(list)), text).toBe(true); return show(out); };
    expect(next('A1! d2 C3!', 'A1! C2! E3!')).toBe('A d C E');
    // C is not mandatory any more: removed when the workflow has lost it.
    expect(next('A1! d2 C3! f4', 'A1!')).toBe('A d f');
    expect(next('A1! B2 C3!', 'C1! A2!')).toBe('C A B');
    expect(next('A1! d1 C2!', 'A1! C2!')).toBe('A+d C');
    // B became mandatory, also for a plan that had removed it.
    expect(next('A1! d2 C3!', 'A1! B2! C3!')).toBe('A d B C');
    expect(next('d1 A2!', 'E1! A2!')).toBe('d E A');
  });

  it('tells what differs from the standard', () => {
    const of = (text) => Object.fromEntries(differences(plan(text), standard).map((d) => [d.name, d.what]));
    expect(of('A1! B2 C3!')).toEqual({});
    expect(of('A1! d2 C3!')).toEqual({ B: 'removed', D: 'added' });
    expect(of('A1! C2! B3')).toEqual({ B: 'moved' });
    expect(of('A1! B1 C2!')).toEqual({ B: 'moved' });
    expect(of('A1! B2>9 C3!')).toEqual({ B: 'changed' });
  });

  it('sees a move past a mandatory step, whichever way it is told', () => {
    const of = (own, standard) => Object.fromEntries(differences(plan(own), steps(standard)).map((d) => [d.name, d.what]));
    expect(of('B1 A2!', 'A1! B2')).toEqual({ B: 'moved' });
    expect(of('C1 D2! A3! B4', 'A1! B2 C3 D4!'.replace('A1!', 'D1!').replace('D4!', 'A4!'))).toEqual({ B: 'moved', C: 'moved' });
    expect(of('C1 D2 A3! B4', 'A1! B2 C3 D4')).toEqual({ C: 'moved', D: 'moved' });
  });

  it('is the standard only when nothing at all differs', () => {
    const is = (own, standard) => isStandard(plan(own), steps(standard));
    expect(is('A1! B2 C2', 'A3! C5 B5')).toBe(true);
    expect(is('B1 A2!', 'A1! B2')).toBe(false);
    expect(is('A1! B1', 'A1! B2')).toBe(false);
    expect(is('A1! c2', 'A1! C2')).toBe(false);
    expect(is('A1!', 'A1! B2')).toBe(false);
    expect(is('A1! B2>9', 'A1! B2>8')).toBe(false);
  });
});

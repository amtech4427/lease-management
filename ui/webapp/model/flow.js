sap.ui.define([], () => {
	"use strict";

	/** Changing the order of workflow steps. Steps are flat, each with its `stageNo`; steps of one stage are decided at the same time. */
	const stagesOf = (steps) => {
		const stages = new Map();
		for (const step of [...steps].sort((a, b) => a.stageNo - b.stageNo)) stages.set(step.stageNo, [...(stages.get(step.stageNo) ?? []), step]);
		return [...stages.values()];
	};
	const flat = (stages) => stages.filter((stage) => stage.length).flatMap((stage, i) => stage.map((step) => Object.assign(step, { stageNo: i + 1 })));

	/** Puts a step beside those of a stage (counted from 0), or into a new stage before it. The step may be new. */
	const place = (steps, step, stage, isBeside) => {
		const stages = stagesOf(steps);
		// Counted before the step leaves its old place, so nothing moves under the pointer.
		const parts = stages.map((own) => own.filter((s) => s.id !== step.id));
		if (isBeside && parts[stage]) parts[stage] = [...parts[stage], step];
		else parts.splice(stage, 0, [step]);
		return flat(parts);
	};
	const at = (steps, id) => {
		const stages = stagesOf(steps);
		const stage = stages.findIndex((own) => own.some((s) => s.id === id));
		return { stage, count: stages.length, isAlone: stages[stage]?.length === 1, step: stages[stage]?.find((s) => s.id === id) };
	};

	return {
		stagesOf, place,
		add: (steps, step) => place(steps, step, stagesOf(steps).length, false),
		remove: (steps, id) => flat(stagesOf(steps).map((stage) => stage.filter((s) => s.id !== id))),
		/** What can be done with a step. Out of a shared stage it first gets a stage of its own. */
		moves(steps, id) {
			const { stage, count, isAlone } = at(steps, id);
			return { earlier: stage > 0 || (stage === 0 && !isAlone), later: stage >= 0 && (stage < count - 1 || !isAlone), beside: stage > 0 };
		},
		earlier(steps, id) {
			const { stage, isAlone, step } = at(steps, id);
			return place(steps, step, isAlone ? stage - 1 : stage, false);
		},
		later(steps, id) {
			const { stage, isAlone, step } = at(steps, id);
			return place(steps, step, isAlone ? stage + 2 : stage + 1, false);
		},
		beside(steps, id) {
			const { stage, step } = at(steps, id);
			return place(steps, step, stage - 1, true);
		}
	};
});

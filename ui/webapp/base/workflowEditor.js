sap.ui.define(["sap/ui/core/Fragment", "sap/ui/model/json/JSONModel", "lease/ui/base/api", "lease/ui/model/assign", "lease/ui/model/flow", "lease/ui/model/formatter"], (Fragment, JSONModel, api, assign, flow, formatter) => {
	"use strict";

	const plain = (value) => (value === null || value === undefined ? "" : String(value).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""));
	const amountOf = (text) => text.replace(/[,\s]/g, "") || null;

	/** A step in the words of the drawing. */
	function toItem(getText, step, currency = "") {
		const amount = step.minimumAmount ? getText("flowFrom", [`${currency} ${formatter.rate(amountOf(String(step.minimumAmount)))}`.trim()]) : "";
		const status = step.status ? getText(`enum_stepStatus_${step.status}`) : "";
		const words = [status, step.isNeeded === false ? getText("flowNotNeeded") : amount, step.isMandatory ? "" : getText(step.isAdded ? "flowAdded" : "flowOptional")].filter(Boolean);
		return {
			id: step.id, stageNo: step.stageNo, name: step.name || getText("flowNoName"), decider: step.decider || "–", note: words.join(", "), isAdded: step.isAdded, isOff: step.isNeeded === false || step.status === "cancelled", status: step.status,
			description: [getText("flowStage", [step.stageNo]), step.name, step.decider, ...words].filter(Boolean).join(", ")
		};
	}

	/**
	 * Editing the steps of a workflow, or of the plan of one draft, where mandatory steps cannot be changed.
	 * @param {object} controller page controller
	 * @param {string} options.own name of the key each step keeps: `key` in a workflow, `sourceKey` in a plan
	 * @param {boolean} [options.isPlan]
	 * @param {function} [options.onChange] called after every change
	 * @returns {Promise<object>} `control` to show, `open(steps, ...)`, `steps()` as the server takes them, `showErrors(fields)`
	 */
	const create = async (controller, { own, isPlan = false, onChange = () => {} }) => {
		const getText = (key, args) => controller.getText(key, args);
		const model = new JSONModel({ items: [], step: null, selected: 0, canEdit: false });
		model.setSizeLimit(2000);
		let steps = [];
		let nextId = 1;
		const chosen = () => steps.find((s) => s.id === model.getProperty("/selected"));
		const isFixed = (step) => isPlan && step.isMandatory;

		const show = () => {
			const step = chosen() ?? null;
			const { canEdit, currencyCode, roles, people } = model.getData();
			const deciders = !step ? [] : step.by === "role" ? roles : people;
			// Someone who lost the right since stays visible until another is chosen.
			const missing = step?.deciderKey && !deciders.some((d) => d.key === step.deciderKey) && step.first?.key === step.deciderKey && step.first.by === step.by;
			assign(model, {
				items: steps.map((s) => ({ ...toItem(getText, s, currencyCode), isFixed: isFixed(s) })), step, selected: step?.id ?? 0, deciders: missing ? [{ key: step.first.key, text: step.first.text }, ...deciders] : deciders,
				isFixed: Boolean(step) && isFixed(step), mayChange: canEdit && Boolean(step) && !isFixed(step), moves: step ? flow.moves(steps, step.id) : {}
			});
			model.refresh(true);
		};
		const changed = (next = steps) => { steps = next; show(); onChange(); };
		const make = (role) => ({ id: nextId++, [own]: null, name: role?.text ?? "", by: "role", deciderKey: role?.key ?? "", decider: role?.text ?? "", minimumAmount: "", isMandatory: !isPlan, isAdded: isPlan, errors: {} });
		const handlers = {
			onSelect(event) { model.setProperty("/selected", event.getParameter("step")); show(); },
			onAdd(event) {
				const step = make(model.getProperty("/roles").find((r) => r.key === event.getParameter("key")));
				model.setProperty("/selected", step.id);
				changed(flow.add(steps, step));
			},
			onPlace(event) {
				const { step: id, key, stage, isBeside } = event.getParameters();
				const step = id ? steps.find((s) => s.id === id) : make(model.getProperty("/roles").find((r) => r.key === key));
				model.setProperty("/selected", step.id);
				changed(flow.place(steps, step, stage, isBeside));
			},
			onMove(event) { changed(flow[event.getSource().getId().split("--").pop()](steps, chosen().id)); },
			onRemove() { changed(flow.remove(steps, chosen().id)); },
			onChange() { chosen().errors = {}; changed(); },
			onBy() { Object.assign(chosen(), { deciderKey: "", decider: "", errors: {} }); changed(); },
			onDecider() {
				const step = chosen();
				const entry = model.getProperty("/deciders").find((d) => d.key === step.deciderKey);
				// A step named after its role follows it.
				if (!step.name || step.name === step.decider) step.name = entry?.text ?? step.name;
				Object.assign(step, { decider: entry?.text ?? "", errors: entry ? {} : { roleId: getText("badChoice") } });
				changed();
			}
		};
		/** Who can be chosen depends on what is approved. */
		const loadDeciders = async (companyCodeId, subjectKind) => {
			const { roles, people } = await api.get(`api/workflows/people?companyCodeId=${companyCodeId}${subjectKind ? `&subjectKind=${subjectKind}` : ""}`);
			const asText = (list) => list.map(({ key, text }) => ({ key: String(key), text }));
			assign(model, { roles: asText(roles), people: asText(people), palette: asText(roles) });
		};
		const control = await Fragment.load({ id: controller.createId(isPlan ? "plan" : "flow"), name: "lease.ui.view.WorkflowEditor", controller: handlers });
		control.setModel(model, "flow");
		return {
			control,
			async open(saved, { companyCodeId, currencyCode, canEdit, subjectKind }) {
				if (canEdit) await loadDeciders(companyCodeId, subjectKind);
				else assign(model, { roles: [], people: [], palette: [] });
				nextId = 1;
				steps = saved.map((s) => {
					const by = s.roleId ? "role" : "person";
					const key = String(s.roleId ?? s.userId);
					return { id: nextId++, [own]: s[own], name: s.name, stageNo: s.stageNo, by, deciderKey: key, decider: s.decider, first: { by, key, text: s.decider }, minimumAmount: plain(s.minimumAmount), isMandatory: s.isMandatory, isAdded: s.isAdded, errors: {} };
				});
				assign(model, { currencyCode, canEdit, isPlan, selected: 0 });
				show();
			},
			/** After the kind of approval changed. */
			async useKind(companyCodeId, subjectKind) { await loadDeciders(companyCodeId, subjectKind); show(); },
			steps: () => steps.map((s) => ({
				[own]: s[own], name: s.name.trim(), stageNo: s.stageNo, roleId: s.by === "role" ? Number(s.deciderKey) || null : null, userId: s.by === "person" ? Number(s.deciderKey) || null : null,
				minimumAmount: amountOf(s.minimumAmount), isMandatory: s.isMandatory
			})),
			/** Puts messages at their steps. Returns those that belong to none. */
			showErrors(fields) {
				const rest = {};
				steps.forEach((s) => { s.errors = {}; });
				for (const [name, message] of Object.entries(fields)) {
					const [, index, field] = /^steps\.(\d+)\.(\w+)$/.exec(name) ?? [];
					if (steps[index]) steps[index].errors[field] = message;
					else rest[name] = message;
				}
				const wrong = steps.find((s) => Object.keys(s.errors).length);
				if (wrong) model.setProperty("/selected", wrong.id);
				show();
				return rest;
			},
			select(index) { if (steps[index]) { model.setProperty("/selected", steps[index].id); show(); } }
		};
	};
	return { create, toItem };
});

sap.ui.define(["sap/ui/core/Control", "sap/ui/core/delegate/ItemNavigation", "lease/ui/model/flow"], (Control, ItemNavigation, flow) => {
	"use strict";

	/**
	 * An approval workflow from left to right: submitted, the stages, approved. Steps above each other are decided at the same time.
	 * Steps can be dragged onto a stage or between two. The page offers the same with buttons, so nothing needs a mouse.
	 * The drawing is one stop for the Tab key; arrow keys move between steps.
	 */
	return Control.extend("lease.ui.base.WorkflowCanvas", {
		metadata: {
			properties: {
				/** { id, stageNo, name, decider, note, description, isFixed, isOff, isAdded, status }: `note` is the last line, `description` says everything in words. */
				steps: { type: "object", defaultValue: null },
				/** { key, text } of what can be dragged in. */
				palette: { type: "object", defaultValue: null },
				paletteText: { type: "string", defaultValue: "" },
				selected: { type: "int", defaultValue: 0 },
				editable: { type: "boolean", defaultValue: false },
				/** Whether pressing a step does something. */
				pressable: { type: "boolean", defaultValue: false },
				label: { type: "string", defaultValue: "" },
				startText: { type: "string", defaultValue: "" },
				endText: { type: "string", defaultValue: "" },
				besideText: { type: "string", defaultValue: "" }
			},
			events: {
				/** Not `id`: UI5 fills that with the control's own when it is 0. */
				select: { parameters: { step: { type: "int" } } },
				add: { parameters: { key: { type: "string" } } },
				/** Dropped: a step, or a new one by `key`. */
				place: { parameters: { step: { type: "int" }, key: { type: "string" }, stage: { type: "int" }, isBeside: { type: "boolean" } } }
			}
		},
		renderer: {
			apiVersion: 2,
			render(rm, canvas) {
				const id = canvas.getId();
				const isEditable = canvas.getEditable();
				rm.openStart("div", canvas).class("leaseFlowBox").openEnd();
				if (isEditable && canvas.getPalette()?.length) {
					rm.openStart("div").class("leaseFlowPalette").attr("role", "group").attr("aria-label", canvas.getPaletteText()).openEnd();
					rm.openStart("span").class("leaseFlowHint").openEnd().text(canvas.getPaletteText()).close("span");
					for (const { key, text } of canvas.getPalette()) {
						rm.openStart("button", `${id}-new-${key}`).class("leaseFlowNew").attr("type", "button").attr("draggable", "true").attr("data-key", key).openEnd().text(text).close("button");
					}
					rm.close("div");
				}
				const stages = flow.stagesOf(canvas.getSteps() ?? []);
				const end = (text) => rm.openStart("div").class("leaseFlowEnd").openEnd().text(text).close("div");
				const gap = (stage) => rm.openStart("div").class("leaseFlowGap").attr("data-stage", stage).attr("aria-hidden", "true").openEnd().close("div");
				rm.openStart("div").class("leaseFlow").attr("role", "group").attr("aria-label", canvas.getLabel()).openEnd();
				end(canvas.getStartText());
				gap(0);
				stages.forEach((steps, i) => {
					rm.openStart("div").class("leaseFlowStage").attr("data-stage", i).openEnd();
					if (steps.length > 1) rm.openStart("div").class("leaseFlowBeside").openEnd().text(canvas.getBesideText()).close("div");
					for (const step of steps) {
						rm.openStart("button", `${id}-step-${step.id}`).class("leaseFlowStep").attr("type", "button").attr("data-step", step.id).attr("title", step.description).attr("aria-label", step.description);
						if (step.isOff) rm.class("leaseFlowOff");
						if (step.isAdded) rm.class("leaseFlowAdded");
						if (step.status) rm.class(`leaseFlow-${step.status}`);
						if (canvas.getPressable()) {
							rm.attr("aria-pressed", String(step.id === canvas.getSelected()));
							if (step.id === canvas.getSelected()) rm.class("leaseFlowSelected");
						} else rm.class("leaseFlowPlain");
						if (isEditable && !step.isFixed) rm.attr("draggable", "true");
						rm.openEnd();
						rm.openStart("span").class("leaseFlowName").openEnd().text(step.name).close("span");
						rm.openStart("span").class("leaseFlowDecider").openEnd().text(step.decider).close("span");
						rm.openStart("span").class("leaseFlowNote").openEnd().text(step.note).close("span");
						rm.close("button");
					}
					rm.close("div");
					gap(i + 1);
				});
				end(canvas.getEndText());
				rm.close("div");
				rm.close("div");
			}
		},

		onAfterRendering() {
			if (!this._navigation) {
				this._navigation = new ItemNavigation();
				this._navigation.setCycling(false);
				this._navigation.setDisabledModifiers({ sapnext: ["alt", "meta", "ctrl"], sapprevious: ["alt", "meta", "ctrl"] });
				this.addDelegate(this._navigation);
			}
			const root = this.getDomRef().querySelector(".leaseFlow");
			this._navigation.setRootDomRef(root);
			const steps = [...root.querySelectorAll(".leaseFlowStep")];
			this._navigation.setItemDomRefs(steps);
			const chosen = steps.findIndex((s) => Number(s.dataset.step) === this.getSelected());
			if (steps.length) this._navigation.setFocusedIndex(chosen >= 0 ? chosen : Math.min(Math.max(this._navigation.getFocusedIndex(), 0), steps.length - 1));
		},
		exit() {
			if (!this._navigation) return;
			this.removeDelegate(this._navigation);
			this._navigation.destroy();
		},

		onclick(event) {
			const step = event.target.closest(".leaseFlowStep");
			const added = event.target.closest(".leaseFlowNew");
			if (step && this.getPressable()) this.fireSelect({ step: Number(step.dataset.step) });
			if (added) this.fireAdd({ key: added.dataset.key });
		},

		// ---- Dragging -------------------------------------------------------------------------

		ondragstart(event) {
			const source = event.target.closest?.("[draggable=true]");
			if (!source || !this.getEditable()) return;
			this._dragged = { step: Number(source.dataset.step ?? 0), key: source.dataset.key ?? "" };
			const { dataTransfer } = event.originalEvent ?? event;
			dataTransfer?.setData("text/plain", source.textContent);
			if (dataTransfer) dataTransfer.effectAllowed = "move";
			this.getDomRef().classList.add("leaseFlowDragging");
		},
		/** The stage or the gap under the pointer. A step alone in its stage cannot go beside itself. */
		target(event) {
			const place = this._dragged && event.target.closest?.(".leaseFlowGap, .leaseFlowStage");
			if (!place) return null;
			return { place, stage: Number(place.dataset.stage), isBeside: place.classList.contains("leaseFlowStage") };
		},
		mark(place) {
			this.getDomRef()?.querySelectorAll(".leaseFlowHere").forEach((node) => { if (node !== place) node.classList.remove("leaseFlowHere"); });
			place?.classList.add("leaseFlowHere");
		},
		ondragover(event) {
			const target = this.target(event);
			this.mark(target?.place);
			if (target) event.preventDefault();
		},
		ondrop(event) {
			const target = this.target(event);
			const dragged = this._dragged;
			this.ondragend();
			if (!target) return;
			event.preventDefault();
			this.firePlace({ ...dragged, stage: target.stage, isBeside: target.isBeside });
		},
		ondragend() {
			this._dragged = null;
			this.mark(null);
			this.getDomRef()?.classList.remove("leaseFlowDragging");
		}
	});
});

sap.ui.define([
	"lease/ui/base/api", "lease/ui/base/chooseDialog", "lease/ui/base/StepDialog", "lease/ui/base/workflowEditor", "sap/m/Button", "sap/m/Dialog", "sap/m/MessageToast", "sap/m/Text", "sap/m/VBox", "sap/ui/Device"
], (api, openChoice, openStepDialog, workflowEditor, Button, Dialog, MessageToast, Text, VBox, Device) => {
	"use strict";

	/**
	 * The section "Approval" of offers, contracts and contract changes: the workflow of a draft, which some may change, and the decisions after submission.
	 * A page adds `approvalPath()`, the address of its record in the API, `reloadApproval()`,
	 * and `approvalKind()`: offer, activation, amendment, renewal or termination.
	 */
	return {
		/** Prepares what the section shows. Called with every record the page shows. */
		showApproval({ approval, plan, terms }) {
			// A returned change is a draft again: its next approval counts, below the decisions of the last one.
			const steps = (plan ?? approval)?.steps ?? [];
			const getText = (key, args) => this.getText(key, args);
			const differences = (plan ?? approval)?.differences ?? [];
			this.getModel("view").setProperty("/flow", {
				isShown: Boolean(approval || plan), isDraft: Boolean(plan),
				items: steps.map((step, i) => workflowEditor.toItem(getText, { ...step, id: step.id ?? i + 1 }, terms.currencyCode)),
				differencesText: differences.length ? this.getText("planDifferences", [differences.map(({ name, what }) => `${name} (${this.getText(`planWhat_${what}`)})`).join(", ")]) : "",
				changedText: plan?.isOwn ? this.getText("planChanged", [plan.changedBy ?? this.getText("system"), this.formatter.dateTime(plan.changedAt)]) : ""
			});
		},

		// ---- The workflow of a draft ----------------------------------------------------------

		async onChangePlan() {
			const { plan, companyCodeId, terms } = this.getModel("lease").getData();
			const view = this.getModel("view");
			view.setProperty("/busy", true);
			let editor;
			try {
				editor = await workflowEditor.create(this, { own: "sourceKey", isPlan: true });
				await editor.open(plan.steps, { companyCodeId, currencyCode: terms.currencyCode, canEdit: true, subjectKind: this.approvalKind() });
			} catch (error) {
				editor?.control.destroy();
				this.showError(error);
				return;
			} finally {
				view.setProperty("/busy", false);
			}
			const before = JSON.stringify(editor.steps());
			const isChanged = () => JSON.stringify(editor.steps()) !== before;
			const save = async () => {
				if (!isChanged()) { dialog.close(); return; }
				dialog.setBusy(true);
				try {
					await api.put(`${this.approvalPath()}/approval-plan`, { version: this.getModel("lease").getProperty("/version"), steps: editor.steps() });
					dialog.close();
					MessageToast.show(this.getText("saved"));
					this.reloadApproval();
				} catch (error) {
					const rest = error.fields ? editor.showErrors(error.fields) : null;
					if (!rest || Object.keys(rest).length || !Object.keys(error.fields).length) this.showError(error);
				} finally {
					if (!dialog.isDestroyed()) dialog.setBusy(false);
				}
			};
			const leave = () => { if (isChanged()) this.confirmDiscard(() => dialog.close()); else dialog.close(); };
			const dialog = new Dialog({
				title: this.getText("planChange"), contentWidth: "72rem", stretch: Device.system.phone, busyIndicatorDelay: 200, escapeHandler: (promise) => { promise.reject(); leave(); },
				content: new VBox({ items: [new Text({ text: this.getText("planChangeText") }).addStyleClass("sapUiSmallMarginBottom"), editor.control] }).addStyleClass("sapUiSmallMargin"),
				beginButton: new Button({ text: this.getText("save"), type: "Emphasized", press: save }),
				endButton: new Button({ text: this.getText("cancel"), press: leave }),
				afterClose: () => dialog.destroy()
			});
			this.getView().addDependent(dialog);
			dialog.addStyleClass(this.getOwnerComponent().getContentDensityClass());
			dialog.open();
		},

		async planStep(send, message) {
			const view = this.getModel("view");
			view.setProperty("/busy", true);
			try {
				await send(`${this.approvalPath()}/approval-plan`, this.getModel("lease").getProperty("/version"));
				MessageToast.show(this.getText(message));
				await this.reloadApproval();
			} catch (error) {
				this.showError(error);
			} finally {
				view.setProperty("/busy", false);
			}
		},
		onStandardPlan() {
			this.confirm(this.getText("planStandardConfirm"), this.getText("planStandard"), () => this.planStep((path, version) => api.remove(`${path}?version=${version}`), "planIsStandard"));
		},
		onUpdatePlan() { this.planStep((path, version) => api.post(path, { version }), "planUpdated"); },

		// ---- Decisions ------------------------------------------------------------------------

		/** Asks for a comment, and for the step when this user can decide several, and sends the decision. */
		decideStep(action, { text, button, required, message }) {
			const { code, approval } = this.getModel("lease").getData();
			const mine = approval.steps.filter((s) => s.isMine && (action !== "approve" || !s.isNeededLater));
			openStepDialog(this, {
				title: `${this.getText(button)}: ${code}`, text: this.getText(text), action: this.getText(button), label: this.getText("field_comment"), required, field: "comment",
				choices: mine.length > 1 ? { label: this.getText("whichStep"), items: mine.map((s) => ({ key: s.id, text: s.name })) } : null,
				send: (comment, reason, chosen) => api.post(`${this.approvalPath()}/${action}`, { version: this.getModel("lease").getProperty("/version"), stepId: Number(chosen) || mine[0].id, comment }),
				onDone: () => {
					MessageToast.show(this.getText(message));
					this.getOwnerComponent().getEventBus().publish("reminders", "changed");
					return this.reloadApproval();
				}
			});
		},

		/** Someone else for a step nobody can decide any more. */
		async onAssignStep(event) {
			const { id, name } = event.getSource().getBindingContext("lease").getObject();
			const { companyCodeId } = this.getModel("lease").getData();
			try {
				const { roles, people } = await api.get(`api/workflows/people?companyCodeId=${companyCodeId}&subjectKind=${this.approvalKind()}`);
				openChoice(this, {
					title: `${this.getText("assignStep")}: ${name}`, text: this.getText("assignStepText"), label: this.getText("field_decider"), action: this.getText("assign"), field: "roleId", withReason: true,
					items: [...roles.map(({ key, text }) => ({ key: `role-${key}`, text: this.getText("assignRole", [text]) })), ...people.map(({ key, text }) => ({ key: `user-${key}`, text }))],
					send: (key, reason) => {
						const [kind, value] = key.split("-");
						return api.post(`api/approval-steps/${id}/assign`, { [kind === "role" ? "roleId" : "userId"]: Number(value), reason });
					},
					onDone: () => {
						MessageToast.show(this.getText("saved"));
						this.getOwnerComponent().getEventBus().publish("reminders", "changed");
						this.reloadApproval();
					}
				});
			} catch (error) {
				this.showError(error);
			}
		}
	};
});

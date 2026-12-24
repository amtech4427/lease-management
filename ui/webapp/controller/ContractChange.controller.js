sap.ui.define([
	"lease/ui/base/TermsEditor",
	"lease/ui/base/api",
	"lease/ui/base/DocumentDialog",
	"lease/ui/base/StepDialog",
	"lease/ui/model/assign",
	"lease/ui/model/formatter",
	"sap/m/MessageToast",
	"sap/ui/core/format/DateFormat"
], (TermsEditor, api, openDocumentDialog, openStepDialog, assign, formatter, MessageToast, DateFormat) => {
	"use strict";

	const isoDate = DateFormat.getDateInstance({ pattern: "yyyy-MM-dd" });
	const asKey = (value) => (value ? String(value) : "");

	/** One change of a contract: an amendment, a renewal or an early end. It shows the complete new terms and what differs. */
	return TermsEditor.extend("lease.ui.controller.ContractChange", {
		headerFields: ["reason", "endDate", "paymentTermId", "notes"],
		termsOf: "contracts",
		takenKey: "changeSpacesTaken",

		onInit() {
			this.createModels(["view", "lease", "choices", "schedule"]);
			this.reset();
			this.getRouter().getRoute("contractChange").attachPatternMatched((event) => {
				const { id, no } = event.getParameter("arguments");
				this.show(id, no);
			});
		},

		reset() {
			this.getModel("view").setData({
				editing: false, spacesLocked: false, busy: false, calculating: false, errors: {}, totals: {}, title: "", subtitle: "", place: "", nextStep: "", takenText: "", postedText: "", scheduleError: "",
				totalsList: [], periodText: "", comparison: []
			});
			this.getModel("lease").setData({ terms: { spaces: [], conditions: [] } });
			this.getModel("schedule").setData({ items: [] });
			this.getModel("choices").setData({ ...this.NO_CHOICES });
		},

		show(id, no) {
			if (!this.getResource("contracts")) { this.getRouter().navTo("home", {}, true); return; }
			this.watchChanges(null);
			clearTimeout(this._timer);
			this._shown = {};
			this._id = id;
			this._no = no;
			this.reset();
			this.byId("objectPage").setSelectedSection(null);
			this.load();
		},

		async load() {
			const shown = this._shown;
			const view = this.getModel("view");
			view.setProperty("/busy", true);
			try {
				const change = await api.get(`api/contracts/${encodeURIComponent(this._id)}/changes/${encodeURIComponent(this._no)}`);
				if (shown === this._shown) this.showChange(change);
			} catch (error) {
				if (shown !== this._shown) return;
				this.showError(error);
				if (error.status === 404 || error.status === 400) this.toList();
			} finally {
				if (shown === this._shown) view.setProperty("/busy", false);
			}
		},

		showChange(change) {
			const { terms, kind, status, isSigned } = change;
			this.getModel("choices").setData({ ...this.NO_CHOICES });
			this.getModel("lease").setData({
				...change, companyKey: asKey(change.companyCodeId), partnerKey: asKey(change.partnerId), paymentTermKey: asKey(terms.paymentTermId), paymentTermText: terms.paymentTermIdText ?? "",
				terms: { ...terms, spaces: terms.spaces.map((space) => ({ ...space, area: this.plainNumber(space.area) })) }
			});
			const name = this.getText(`enum_changeKind_${kind}`);
			const next = { draft: "changeDraftNext", returned: "changeReturnedNext", approved: isSigned ? "changeActivateNext" : "changeSignNext" }[status];
			assign(this.getModel("view"), {
				editing: false, spacesLocked: kind === "termination", errors: {}, title: `${name}: ${change.partnerName}`, place: name,
				subtitle: this.getText("changeSubtitle", [change.code, change.versionNo]),
				nextStep: next && (change.canEdit || change.canActivate) ? this.getText(next) : "",
				comparison: this.compare(change)
			});
			this.showSchedule(change.schedule, change.decimals);
			this.showApproval(change);
			this.showTaken(change.taken);
			this.showPosted(change.posted);
			this.watchChanges(null);
		},

		/** Lines the change would replace are posted already. Said early, so finance can reverse them before the change is signed. */
		showPosted(posted) {
			this.getModel("view").setProperty("/postedText", posted ? this.getText("changePosted", [posted.count, formatter.date(posted.from), formatter.date(posted.to)]) : "");
		},

		/** What differs from the terms before, in words. */
		compare({ comparison, before, totalRent, schedule, decimals, terms }) {
			const show = (field, value) => (value && field.endsWith("Date") ? formatter.date(value) : formatter.orDash(value));
			const rent = schedule.totals?.rent ?? totalRent;
			return [
				...comparison.map(({ field, from, to, isHidden }) => ({ name: this.getText(`field_${field}`), from: isHidden ? this.getText("notInRole") : show(field, from), to: isHidden ? this.getText("notInRole") : show(field, to) })),
				...(before.totalRent === null || Number(rent) === Number(before.totalRent) ? [] : [{
					name: this.getText("scheduleTotalRent"), from: formatter.money(before.totalRent, decimals, terms.currencyCode), to: formatter.money(rent, decimals, terms.currencyCode)
				}])
			];
		},

		statusText(status, isCurrent) {
			return !status ? "" : this.getText(status === "active" && !isCurrent ? "earlierVersion" : `enum_changeStatus_${status}`);
		},

		// ---- Entering ---------------------------------------------------------------------

		newCondition() { return { validFrom: this.getModel("lease").getProperty("/effectiveFrom") }; },
		sendPreview(terms) { return api.post(`api/contracts/${this._id}/change/preview`, { terms }); },

		payload() {
			const { reason, notes } = this.getModel("lease").getData();
			return { reason: reason?.trim() || null, notes: notes?.trim() || null, terms: this.enteredTerms() };
		},

		async onEdit() {
			const shown = this._shown;
			const view = this.getModel("view");
			view.setProperty("/busy", true);
			try {
				const found = await api.get(`api/contracts/${this._id}/change/choices`);
				if (shown !== this._shown) return;
				this.getModel("choices").setData({ ...this.NO_CHOICES, ...found });
				view.setProperty("/editing", true);
				this.watch();
			} catch (error) {
				this.showError(error);
			} finally {
				view.setProperty("/busy", false);
			}
		},

		onDate(event) {
			const name = this.clearError(event);
			if (event.getParameter("valid")) this.refresh();
			else this.getModel("view").setProperty(`/errors/${name}`, this.getText("badDate"));
		},

		async onSave() {
			const view = this.getModel("view");
			if (view.getProperty("/errors/endDate") === this.getText("badDate")) { this.byId("endDate").focus(); return; }
			clearTimeout(this._timer);
			this._previewRequest = (this._previewRequest || 0) + 1;
			view.setProperty("/busy", true);
			try {
				const saved = await api.patch(`api/contracts/${this._id}/change`, { ...this.payload(), version: this.getModel("lease").getProperty("/version") });
				MessageToast.show(this.getText("saved"));
				this.showChange(saved);
			} catch (error) {
				this.showErrors(error);
			} finally {
				assign(view, { busy: false, calculating: false });
			}
		},

		onCancel() {
			this.confirmLeave(() => {
				clearTimeout(this._timer);
				this._shown = {};
				assign(this.getModel("view"), { editing: false, errors: {}, calculating: false });
				this.load();
			});
		},

		// ---- Steps ------------------------------------------------------------------------

		onSubmit() {
			this.confirm(this.getText("changeSubmitConfirm"), this.getText("submitOffer"), async () => {
				const view = this.getModel("view");
				view.setProperty("/busy", true);
				try {
					this.showChange(await api.post(`api/contracts/${this._id}/change/submit`, { version: this.getModel("lease").getProperty("/version") }));
					MessageToast.show(this.getText("changeSubmitted"));
				} catch (error) {
					this.showErrors(error);
				} finally {
					view.setProperty("/busy", false);
				}
			});
		},

		/** Opens the dialog of a step and shows the change as it is afterwards. */
		step(action, { text, button, message, field = "comment", ...options }) {
			const { code, version } = this.getModel("lease").getData();
			openStepDialog(this, {
				title: `${this.getText(button)}: ${code}`, text: this.getText(text), action: this.getText(button), label: this.getText(`field_${field}`), field, ...options,
				send: (value) => api.post(`api/contracts/${this._id}/change/${action}`, { version, [field]: value }),
				onDone: () => {
					MessageToast.show(this.getText(message));
					this.getOwnerComponent().getEventBus().publish("reminders", "changed");
					this.load();
				}
			});
		},
		approvalKind() { return this.getModel("lease").getProperty("/kind"); },
		approvalPath() { return `api/contracts/${this._id}/change`; },
		reloadApproval() { return this.load(); },
		onApprove() { this.decideStep("approve", { text: "changeApproveText", button: "approveOffer", message: "approvalSaved" }); },
		onReturn() { this.decideStep("return", { text: "changeReturnText", button: "returnOffer", required: true, message: "changeReturned" }); },
		onReject() { this.decideStep("reject", { text: "changeRejectText", button: "rejectOffer", required: true, message: "changeRejected" }); },
		onCancelChange() { this.step("cancel", { text: "changeCancelText", button: "cancelChange", required: true, message: "changeCancelled" }); },
		onActivate() {
			this.step("activate", { text: "changeActivateText", button: "activateChange", required: true, message: "changeActivated", field: "signedOn", isDate: true, value: isoDate.format(new Date()) });
		},
		onAddSigned() {
			openDocumentDialog(this, {
				path: `api/contracts/${this._id}/documents`, types: this.getModel("lease").getProperty("/documentTypes"), type: "SIGNED_CONTRACT",
				onDone: () => { MessageToast.show(this.getText("documentAdded")); this.load(); }
			});
		},

		onPrint() {
			const { schedule } = this.getModel("lease").getData();
			if (!schedule.totals) { this.showErrors({ status: 409, message: this.getText("changeIncomplete"), fields: schedule.errors }); return; }
			this.openPrint(`api/contracts/${this._id}/changes/${this._no}/print`);
		},

		toList() { this.confirmLeave(() => this.getRouter().navTo("list", { resource: "contracts" })); },
		toContract() { this.confirmLeave(() => this.getRouter().navTo("contract", { id: this._id })); }
	});
});

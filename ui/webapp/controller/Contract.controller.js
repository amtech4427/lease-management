sap.ui.define([
	"lease/ui/base/TermsController",
	"lease/ui/base/api",
	"lease/ui/base/approvalPlan",
	"lease/ui/base/DocumentTable",
	"lease/ui/base/RelatedTable",
	"lease/ui/base/StepDialog",
	"lease/ui/model/assign",
	"lease/ui/model/formatter",
	"sap/m/MessageToast",
	"sap/ui/core/format/DateFormat"
], (TermsController, api, approvalPlan, DocumentTable, RelatedTable, openStepDialog, assign, formatter, MessageToast, DateFormat) => {
	"use strict";

	/** The type of a signed copy, which activating a contract needs. */
	const SIGNED = "SIGNED_CONTRACT";
	const isoDate = DateFormat.getDateInstance({ pattern: "yyyy-MM-dd" });

	/** A lease contract. Its terms were approved, so this page shows them and never edits them. A change of them has its own page. */
	return TermsController.extend("lease.ui.controller.Contract", {
		...approvalPlan,

		onInit() {
			this.createModels(["view", "lease", "schedule"]);
			this._documents = new DocumentTable(this, {
				path: () => `api/contracts/${this._id}/documents`, onChanged: () => this.load(),
				nextType: () => {
					const { canActivate, canSubmit, change, documents } = this.getModel("lease").getData();
					const versionNo = change?.versionNo ?? (canActivate || canSubmit ? 1 : 0);
					return versionNo && !documents.some((d) => d.versionNo === versionNo) ? SIGNED : null;
				}
			});
			this.byId("documentsBox").addItem(this._documents.table);
			this._related = new RelatedTable(this);
			this.byId("relatedBox").addItem(this._related.table);
			this.reset();
			this.getRouter().getRoute("contract").attachPatternMatched((event) => this.show(event.getParameter("arguments").id));
		},

		reset() {
			this.getModel("view").setData({
				editing: false, busy: false, calculating: false, title: "", place: "", nextStep: "", changeText: "", changes: [], totals: {}, totalsList: [], periodText: "", scheduleError: ""
			});
			this.getModel("lease").setData({ terms: { spaces: [], conditions: [] }, documents: [], versions: [] });
			this._documents.show({ items: [], canUpload: false });
			this._related.show();
			this.getModel("schedule").setData({ items: [] });
		},

		show(id) {
			this._resource = this.getResource("contracts");
			if (!this._resource) { this.getRouter().navTo("home", {}, true); return; }
			this._id = id;
			this.reset();
			// Back to the top with the header open, also when the last record was left further down.
			this.byId("objectPage").setSelectedSection(null);
			this.load();
		},

		async load() {
			const id = this._id;
			const view = this.getModel("view");
			const isCurrent = () => id === this._id;
			view.setProperty("/busy", true);
			try {
				const [contract, changes] = await Promise.all([
					api.get(`api/contracts/${encodeURIComponent(id)}`), api.get(`api/data/contracts/${encodeURIComponent(id)}/changes`)
				]);
				if (!isCurrent()) return;
				this.getModel("lease").setData(contract);
				this._related.show("contracts", contract.id).catch((error) => this.showError(error));
				this._documents.show({ items: contract.documents, types: contract.documentTypes, canUpload: contract.canUpload, canOpen: contract.canOpenDocuments });
				const isSigned = contract.documents.some((d) => d.documentType === SIGNED);
				assign(view, {
					title: contract.partnerName, place: contract.code, isSigned,
					nextStep: this.nextStep(contract, isSigned),
					changeText: contract.change ? this.getText("changeOpen", [
						this.getText(`enum_changeKind_${contract.change.kind}`), formatter.date(contract.change.effectiveFrom), this.getText(`enum_changeStatus_${contract.change.status}`)
					]) : "",
					changes: changes.items.map((change) => this.describeChange(this._resource, change))
				});
				this.showSchedule(contract.schedule, contract.decimals);
				this.showApproval(contract);
			} catch (error) {
				if (!isCurrent()) return;
				this.showError(error);
				if (error.status === 404 || error.status === 400) this.toList();
			} finally {
				if (isCurrent()) view.setProperty("/busy", false);
			}
		},

		/** What comes next for a draft. Where approval is set up, it comes between signing and activating. */
		nextStep({ canActivate, canSubmit, canTakeBack, needsApproval, versionStatus }, isSigned) {
			if (canSubmit) return this.getText(isSigned ? "submitContractNext" : "signSubmitNext");
			if (canActivate) return this.getText(!isSigned ? "signNext" : versionStatus === "approved" ? "activateApproved" : "activateNext");
			return canTakeBack && needsApproval ? this.getText("waitsForApproval") : "";
		},

		statusText(status, versionStatus) { return status ? this.getText(`enum_contractStatus_${status === "draft" ? versionStatus : status}`) : ""; },
		activatedText(value) { return value ? formatter.dateTime(value) : this.getText("notActive"); },

		versionText(status, isCurrent) { return !status ? "" : this.getText(status === "active" && !isCurrent ? "earlierVersion" : `enum_changeStatus_${status}`); },
		kindText(kind) { return kind ? this.getText(`enum_changeKind_${kind}`) : ""; },

		// ---- Steps ------------------------------------------------------------------------

		/** Opens the dialog of a step and shows the contract as it is afterwards. */
		step(action, message, options) {
			const { id, version } = this.getModel("lease").getData();
			openStepDialog(this, {
				...options, required: true,
				send: (value) => api.post(`api/contracts/${id}/${action}`, { version, [options.field]: value }),
				onDone: () => {
					MessageToast.show(this.getText(message));
					this.load();
				}
			});
		},

		/** A step that asks nothing but whether it is meant. */
		confirmStep(action, { text, button, message }) {
			this.confirm(this.getText(text), this.getText(button), async () => {
				const view = this.getModel("view");
				view.setProperty("/busy", true);
				try {
					await api.post(`api/contracts/${this._id}/${action}`, { version: this.getModel("lease").getProperty("/version") });
					MessageToast.show(this.getText(message));
					this.getOwnerComponent().getEventBus().publish("reminders", "changed");
					await this.load();
				} catch (error) {
					this.showError(error);
				} finally {
					view.setProperty("/busy", false);
				}
			});
		},
		onSubmit() { this.confirmStep("submit", { text: "contractSubmitText", button: "submitOffer", message: "contractSubmitted" }); },
		onTakeBack() { this.confirmStep("take-back", { text: "takeBackText", button: "takeBack", message: "takenBack" }); },

		approvalKind: () => "activation",
		approvalPath() { return `api/contracts/${this._id}`; },
		reloadApproval() { return this.load(); },
		onApprove() { this.decideStep("approve", { text: "contractApproveText", button: "approveOffer", message: "approvalSaved" }); },
		onReturn() { this.decideStep("return", { text: "contractReturnText", button: "returnOffer", required: true, message: "contractReturned" }); },

		onActivate() {
			this.step("activate", "activated", {
				title: `${this.getText("activateContract")}: ${this.getModel("lease").getProperty("/code")}`, text: this.getText("activateText"), action: this.getText("activateContract"),
				label: this.getText("field_signedOn"), field: "signedOn", isDate: true, value: isoDate.format(new Date())
			});
		},

		onCancelContract() {
			this.step("cancel", "cancelled", {
				title: `${this.getText("cancelContract")}: ${this.getModel("lease").getProperty("/code")}`, text: this.getText("cancelText"), action: this.getText("cancelContract"),
				label: this.getText("field_comment"), field: "comment"
			});
		},

		// ---- Changes of a contract in force -------------------------------------------------

		openChange(versionNo) { this.getRouter().navTo("contractChange", { id: this._id, no: versionNo }); },
		onOpenChange() { this.openChange(this.getModel("lease").getProperty("/change/versionNo")); },
		onOpenVersion(event) {
			const { kind, versionNo } = event.getSource().getBindingContext("lease").getObject();
			if (kind !== "original") this.openChange(versionNo);
		},

		/** Asks for the date and the reason, and opens the draft of the change. */
		startChange(kind, { text, button, field, value }) {
			const { id, code, version } = this.getModel("lease").getData();
			let versionNo;
			openStepDialog(this, {
				title: `${this.getText(button)}: ${code}`, text: this.getText(text), action: this.getText("startChange"), label: this.getText(`changeDate_${kind}`), field, value,
				isDate: true, required: true, withReason: true,
				send: async (date, reason) => { ({ versionNo } = await api.post(`api/contracts/${id}/changes`, { version, kind, [field]: date, reason })); },
				onDone: () => this.openChange(versionNo)
			});
		},
		onAmend() {
			const now = new Date();
			const next = isoDate.format(new Date(now.getFullYear(), now.getMonth() + 1, 1));
			const { effectiveFrom, terms: { endDate } } = this.getModel("lease").getData();
			this.startChange("amendment", { text: "amendText", button: "amendContract", field: "effectiveFrom", value: next >= effectiveFrom && next <= endDate ? next : "" });
		},
		onRenew() {
			const [year, month, day] = this.getModel("lease").getProperty("/terms/endDate").split("-").map(Number);
			// One more year, counted from the day after, so that the end of February works out too.
			const next = new Date(year, month - 1, day + 1);
			const value = isoDate.format(new Date(next.getFullYear() + 1, next.getMonth(), next.getDate() - 1));
			this.startChange("renewal", { text: "renewText", button: "renewContract", field: "endDate", value });
		},
		onTerminate() { this.startChange("termination", { text: "terminateText", button: "terminateContract", field: "endDate" }); },

		onPrint() { this.openPrint(`api/contracts/${this._id}/print`); },
		onPrintSchedule() { this.openPrint(`api/contracts/${this._id}/schedule`); },
		onOpenOffer() { this.getRouter().navTo("offer", { id: this.getModel("lease").getProperty("/offerId") }); },
		toList() { this.getRouter().navTo("list", { resource: "contracts" }); }
	});
});

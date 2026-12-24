sap.ui.define([
	"lease/ui/base/TermsEditor",
	"lease/ui/base/DocumentDialog",
	"lease/ui/base/DocumentTable",
	"lease/ui/base/RelatedTable",
	"lease/ui/base/api",
	"lease/ui/base/companyChoice",
	"lease/ui/model/assign",
	"lease/ui/model/formatter",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/ui/core/format/DateFormat"
], (TermsEditor, openDocumentDialog, DocumentTable, RelatedTable, api, companyChoice, assign, formatter, MessageBox, MessageToast, DateFormat) => {
	"use strict";

	/** The type of the letter a tenant signed, which accepting an offer needs. */
	const SIGNED_LETTER = "SIGNED_OFFER";
	const isoDate = DateFormat.getDateInstance({ pattern: "yyyy-MM-dd" });
	const KEYS = { companyKey: "companyCodeId", partnerKey: "partnerId", contractTypeKey: "contractTypeId" };
	const HEADER_FIELDS = ["partnerId", "contractTypeId", "startDate", "endDate", "paymentTermId", "validUntil", "notes"];
	const asKey = (value) => (value ? String(value) : "");

	/** A lease offer: terms, spaces, conditions and the payment schedule, which follows every change. */
	return TermsEditor.extend("lease.ui.controller.Offer", {
		headerFields: HEADER_FIELDS,
		termsOf: "offers",
		takenKey: "spacesTaken",

		onInit() {
			this.createModels(["view", "lease", "choices", "schedule"]);
			this._documents = new DocumentTable(this, {
				path: () => this.documentPath(), onChanged: () => this.reloadApproval(),
				nextType: () => { const { canAccept, hasSignedLetter } = this.getModel("lease").getData(); return canAccept && !hasSignedLetter ? SIGNED_LETTER : null; }
			});
			this.byId("documentsBox").addItem(this._documents.table);
			this._related = new RelatedTable(this);
			this.byId("relatedBox").addItem(this._related.table);
			this.reset();
			this.getRouter().getRoute("offer").attachPatternMatched((event) => {
				const { id, "?query": query } = event.getParameter("arguments");
				this.show(id, query);
			});
		},

		reset() {
			this.getModel("view").setData({
				editing: false, busy: false, isNew: false, canChangeParties: false, calculating: false, errors: {}, totals: {}, changes: [],
				title: "", subtitle: "", place: "", oldText: "", takenText: "", scheduleError: "", totalsList: [], periodText: ""
			});
			this.getModel("lease").setData({ terms: { spaces: [], conditions: [] }, revisions: [] });
			this.getModel("schedule").setData({ items: [] });
			this._documents.show({ items: [], canUpload: false });
			this._related.show();
			this.getModel("choices").setData({ ...this.NO_CHOICES });
		},

		show(id, query = {}) {
			const resource = this.getResource("offers");
			if (!resource || (id === "new" && !resource.canCreate)) { this.getRouter().navTo("home", {}, true); return; }
			this._resource = resource;
			this.watchChanges(null);
			clearTimeout(this._timer);
			this._shown = {};
			this.reset();
			this.byId("objectPage").setSelectedSection(null);
			if (id === "new") this.startNew(query);
			else this.load(id, query.revision);
		},

		// ---- Data -------------------------------------------------------------------------

		async load(id, revision) {
			const shown = this._shown;
			this.getModel("view").setProperty("/busy", true);
			try {
				const [offer, changes] = await Promise.all([
					api.get(`api/offers/${encodeURIComponent(id)}${revision ? `?revision=${encodeURIComponent(revision)}` : ""}`),
					api.get(`api/data/offers/${encodeURIComponent(id)}/changes`)
				]);
				if (shown !== this._shown) return;
				this.showOffer(offer);
				this.getModel("view").setProperty("/changes", changes.items.map((change) => this.describeChange(this._resource, change)));
			} catch (error) {
				if (shown !== this._shown) return;
				this.showError(error);
				if (error.status === 404 || error.status === 400) this.toList();
			} finally {
				if (shown === this._shown) this.getModel("view").setProperty("/busy", false);
			}
		},

		/** Shows a saved offer. The lists hold its own entries, so their texts appear without loading everything else. */
		showOffer(offer) {
			const { terms } = offer;
			const entry = (record, name) => (record[name] ? [{ key: record[name], text: record[`${name}Text`] }] : []);
			this.getModel("choices").setData({
				...this.NO_CHOICES,
				contractTypes: entry(offer, "contractTypeId")
			});
			this.getModel("lease").setData({
				...offer, companyKey: asKey(offer.companyCodeId), partnerKey: asKey(offer.partnerId), contractTypeKey: asKey(offer.contractTypeId),
				paymentTermKey: asKey(terms.paymentTermId), paymentTermText: terms.paymentTermIdText ?? "",
				terms: { ...terms, spaces: terms.spaces.map((space) => ({ ...space, area: this.plainNumber(space.area) })) }
			});
			assign(this.getModel("view"), {
				editing: false, isNew: false, canChangeParties: false, errors: {}, title: offer.partnerName, place: offer.code,
				subtitle: this.getText("revisionText", [offer.revisionNo]),
				oldText: offer.isCurrent ? "" : this.getText("oldRevision", [offer.revisionNo])
			});
			this.showSchedule(offer.schedule, offer.decimals);
			this.showApproval(offer);
			this._related.show("offers", offer.id).catch((error) => this.showError(error));
			this._documents.show({ items: offer.documents, types: offer.documentTypes, canUpload: offer.canUpload, canOpen: offer.canOpenDocuments });
			this.showTaken(offer.taken);
			this.watchChanges(null);
		},

		statusText(status) { return status ? this.getText(`enum_offerStatus_${status}`) : ""; },
		submittedText(value) { return value ? formatter.dateTime(value) : this.getText("notSubmitted"); },

		// ---- Entering ---------------------------------------------------------------------

		/** @param {object} query the company code, and maybe a space to begin with, as chosen in the list of vacant spaces */
		async startNew(query) {
			const shown = this._shown;
			const company = await companyChoice.companyOfNew(this, { resource: "offers", route: "offer", query });
			if (!company || shown !== this._shown) return;
			const view = this.getModel("view");
			const today = new Date();
			const firstOfNext = new Date(today.getFullYear(), today.getMonth() + 1, 1);
			this.getModel("lease").setData({
				companyKey: String(company.key), companyCodeIdText: company.text, partnerKey: "", partnerIdText: "", contractTypeKey: "", paymentTermKey: "", paymentTermText: "", notes: "",
				validUntil: isoDate.format(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 30)), revisions: [],
				terms: {
					startDate: isoDate.format(firstOfNext), endDate: isoDate.format(new Date(firstOfNext.getFullYear() + 1, firstOfNext.getMonth(), 0)),
					spaces: [], conditions: [], currencyCode: ""
				}
			});
			const title = this.getText("offerNew");
			assign(view, { isNew: true, editing: true, canChangeParties: true, title, place: title });
			this.showSchedule({ items: [], totals: null });
			view.setProperty("/busy", true);
			try {
				await this.loadChoices();
				if (shown !== this._shown) return;
				const chosen = this.getModel("choices").getProperty("/spaces").find(({ key }) => String(key) === query.space);
				if (chosen) this.addSpaces([chosen]);
			} catch (error) {
				if (shown === this._shown) this.showError(error);
			} finally {
				if (shown === this._shown) {
					view.setProperty("/busy", false);
					this.watch();
				}
			}
		},

		/** Loads what can be chosen. Entries the offer already uses stay in the lists even when they are blocked by now. */
		async loadChoices() {
			const shown = this._shown;
			const offer = this.getModel("lease");
			const start = offer.getProperty("/terms/startDate");
			const query = new URLSearchParams({ companyCodeId: offer.getProperty("/companyKey") });
			if (offer.getProperty("/partnerKey")) query.set("partnerId", offer.getProperty("/partnerKey"));
			if (start) query.set("on", start);
			this._choiceRequest = (this._choiceRequest || 0) + 1;
			const request = this._choiceRequest;
			const found = await api.get(`api/offers/choices?${query}`);
			if (shown !== this._shown || request !== this._choiceRequest) return;
			const old = this.getModel("choices").getData();
			const merged = { ...this.NO_CHOICES, ...found };
			const chosen = offer.getProperty("/contractTypeKey");
			const kept = old.contractTypes.find((entry) => String(entry.key) === chosen);
			if (kept && !merged.contractTypes.some((entry) => String(entry.key) === chosen)) merged.contractTypes = [kept, ...merged.contractTypes];
			this.getModel("choices").setData(merged);
			if (this.getModel("view").getProperty("/isNew")) {
				if (!offer.getProperty("/contractTypeKey") && merged.contractTypes.length === 1) offer.setProperty("/contractTypeKey", String(merged.contractTypes[0].key));
				offer.setProperty("/terms/currencyCode", merged.companyCodes.find((c) => String(c.key) === offer.getProperty("/companyKey"))?.currencyCode ?? "");
			}
		},

		payload() {
			const data = this.getModel("lease").getData();
			return {
				...Object.fromEntries(Object.entries(KEYS).map(([key, name]) => [name, Number(data[key]) || null])),
				validUntil: data.validUntil || null, notes: data.notes?.trim() || null,
				terms: this.enteredTerms()
			};
		},

		canPreview() {
			return Boolean(this.getModel("lease").getProperty("/contractTypeKey"));
		},

		sendPreview(terms) {
			const { companyCodeId, contractTypeId } = this.payload();
			const { id } = this.getModel("lease").getData();
			return api.post("api/offers/preview", { ...(id ? { offerId: id } : {}), companyCodeId, contractTypeId, terms });
		},

		async onEdit() {
			const view = this.getModel("view");
			view.setProperty("/busy", true);
			try {
				await this.loadChoices();
				assign(view, { editing: true, canChangeParties: this.getModel("lease").getProperty("/canChangeParties") });
				this.watch();
			} catch (error) {
				this.showError(error);
			} finally {
				view.setProperty("/busy", false);
			}
		},

		async onDate(event) {
			const name = this.clearError(event);
			if (!event.getParameter("valid")) {
				this.getModel("view").setProperty(`/errors/${name}`, this.getText("badDate"));
				return;
			}
			if (name === "startDate") await this.loadChoices().catch((error) => this.showError(error));
			if (name !== "validUntil") this.refresh();
		},

		onPartnerHelp(event) {
			this.clearError(event);
			this.lookUp("offers", "partnerId", { onChoose: (entry) => this.takePartner(entry) });
		},

		async takePartner({ key, text }) {
			const offer = this.getModel("lease");
			offer.setProperty("/partnerKey", String(key));
			offer.setProperty("/partnerIdText", text);
			try {
				await this.loadChoices();
			} catch (error) {
				this.showError(error);
				return;
			}
			// Another tenant or page may have been opened meanwhile.
			if (offer.getProperty("/partnerKey") !== String(key) || !this.takeTenantSettings()) return;
			MessageToast.show(this.getText("taxesFollowTenant"));
			this.refresh();
		},

		/** Applies the payment term and tax codes set up for the tenant. Returns whether there was anything to apply. */
		takeTenantSettings() {
			const tenant = this.tenant();
			if (!tenant) return false;
			const offer = this.getModel("lease");
			const { conditionTypes } = this.getModel("choices").getData();
			if (tenant.paymentTermId) {
				offer.setProperty("/paymentTermKey", String(tenant.paymentTermId));
				offer.setProperty("/paymentTermText", tenant.paymentTermIdText);
			}
			const { conditions } = offer.getProperty("/terms");
			offer.setProperty("/terms/conditions", conditions.map((row) =>
				this.withTexts({ ...row, ...this.taxesFor(conditionTypes.find((type) => type.key === row.conditionTypeId)) })));
			return conditions.length > 0;
		},

		// ---- Saving and steps -------------------------------------------------------------

		async onSave() {
			const view = this.getModel("view");
			const errors = view.getProperty("/errors");
			const open = HEADER_FIELDS.find((name) => errors[name] === this.getText("badDate") || errors[name] === this.getText("badChoice"));
			if (open) { this.byId(open).focus(); return; }
			clearTimeout(this._timer);
			this._previewRequest = (this._previewRequest || 0) + 1;
			view.setProperty("/busy", true);
			const { id, version } = this.getModel("lease").getData();
			try {
				const saved = id ? await api.patch(`api/offers/${id}`, { ...this.payload(), version }) : await api.post("api/offers", this.payload());
				this.watchChanges(null);
				MessageToast.show(id ? this.getText("saved") : this.getText("created", [this.getText("one_offers")]));
				if (id) await this.load(id);
				else this.getRouter().navTo("offer", { id: saved.id }, true);
			} catch (error) {
				this.showErrors(error);
			} finally {
				assign(view, { busy: false, calculating: false });
			}
		},

		onCancel() {
			const { id } = this.getModel("lease").getData();
			this.confirmLeave(() => {
				clearTimeout(this._timer);
				if (!id) { this.toList(); return; }
				this._shown = {};
				assign(this.getModel("view"), { editing: false, canChangeParties: false, errors: {}, calculating: false });
				this.load(id);
			});
		},

		async step(action, message) {
			const { id, version } = this.getModel("lease").getData();
			const view = this.getModel("view");
			view.setProperty("/busy", true);
			try {
				await api.post(`api/offers/${id}/${action}`, { version });
				MessageToast.show(this.getText(message));
				await this.load(id);
			} catch (error) {
				this.showErrors(error);
			} finally {
				view.setProperty("/busy", false);
			}
		},

		onSubmit() {
			this.confirm(this.getText("submitConfirm", [this.getModel("lease").getProperty("/code")]), this.getText("submitOffer"), () => this.step("submit", "submitted"));
		},
		onRevise() {
			const { revisionNo, status } = this.getModel("lease").getData();
			this.confirm(this.getText(status === "approved" ? "reviseApprovedConfirm" : "reviseConfirm", [revisionNo + 1, revisionNo]), this.getText("reviseOffer"), () => this.step("revise", "revised"));
		},
		onWithdraw() {
			this.confirm(this.getText("withdrawConfirm", [this.getModel("lease").getProperty("/code")]), this.getText("withdrawOffer"), () => this.step("withdraw", "withdrawn"));
		},

		// ---- Approval and what follows ------------------------------------------------------

		approvalKind: () => "offer",
		approvalPath() { return `api/offers/${this.getModel("lease").getProperty("/id")}`; },
		reloadApproval() { return this.load(this.getModel("lease").getProperty("/id")); },
		onApprove() { this.decideStep("approve", { text: "approveText", button: "approveOffer", message: "approvalSaved" }); },
		onReturn() { this.decideStep("return", { text: "returnText", button: "returnOffer", required: true, message: "returned" }); },
		onReject() { this.decideStep("reject", { text: "rejectText", button: "rejectOffer", required: true, message: "rejected" }); },

		documentPath() { return `api/offers/${this.getModel("lease").getProperty("/id")}/documents`; },

		/** The letter the tenant signed is part of accepting. If it is here already, there is nothing to choose. */
		onAccept() {
			const { partnerName, hasSignedLetter, documentTypes } = this.getModel("lease").getData();
			if (!hasSignedLetter) {
				openDocumentDialog(this, {
					path: this.documentPath(), types: documentTypes, type: SIGNED_LETTER, title: this.getText("acceptOffer"), action: this.getText("acceptOffer"), intro: this.getText("acceptSigned", [partnerName]),
					onDone: async () => { await this.step("accept", "accepted"); if (this.getModel("lease").getProperty("/status") === "approved") this.reloadApproval(); }
				});
				return;
			}
			this.confirm(this.getText("acceptConfirm", [this.getModel("lease").getProperty("/partnerName")]), this.getText("acceptOffer"), () => this.step("accept", "accepted"));
		},

		onConvert() {
			const { id, code, version } = this.getModel("lease").getData();
			this.confirm(this.getText("convertConfirm", [code]), this.getText("convertOffer"), async () => {
				const view = this.getModel("view");
				view.setProperty("/busy", true);
				try {
					const contract = await api.post(`api/offers/${id}/convert`, { version });
					MessageToast.show(this.getText("created", [contract.code]));
					this.getRouter().navTo("contract", { id: contract.id });
				} catch (error) {
					this.showErrors(error);
				} finally {
					view.setProperty("/busy", false);
				}
			});
		},
		onOpenContract() { this.getRouter().navTo("contract", { id: this.getModel("lease").getProperty("/contract/id") }); },

		onLetter() {
			const { id, revisionNo, schedule } = this.getModel("lease").getData();
			if (!schedule.totals) { this.showErrors({ status: 409, message: this.getText("letterIncomplete"), fields: schedule.errors }); return; }
			this.openPrint(`api/offers/${id}/letter?revision=${revisionNo}`);
		},

		onOpenRevision(event) {
			const { revisionNo } = event.getSource().getBindingContext("lease").getObject();
			this.getRouter().navTo("offer", { id: this.getModel("lease").getProperty("/id"), "?query": { revision: revisionNo } });
		},
		onOpenCurrent() { this.getRouter().navTo("offer", { id: this.getModel("lease").getProperty("/id") }); },
		toList() { this.getRouter().navTo("list", { resource: "offers" }); },
		onBack() { this.confirmLeave(() => this.toList()); }
	});
});

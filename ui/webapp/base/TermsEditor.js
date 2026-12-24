sap.ui.define([
	"lease/ui/base/ConditionDialog",
	"lease/ui/base/LookupDialog",
	"lease/ui/base/TermsController",
	"lease/ui/base/approvalPlan",
	"lease/ui/model/formatter",
	"sap/m/SelectDialog",
	"sap/m/StandardListItem",
	"sap/ui/model/Filter",
	"sap/ui/model/json/JSONModel"
], (openConditionDialog, openLookup, TermsController, approvalPlan, formatter, SelectDialog, StandardListItem, Filter, JSONModel) => {
	"use strict";

	const PREVIEW_DELAY = 350;
	const CONDITION_FIELDS = [
		"conditionTypeId", "spaceId", "calculation", "amount", "frequency", "timing", "billingDay", "validFrom", "validTo", "freeMonths", "escalationKind",
		"escalationValue", "escalationEveryMonths", "escalationCompounds", "firstIncreaseOn", "applyTo", "applyMonths", "outputTaxCodeId", "withholdingTaxCodeId"
	];
	const conditionValues = (row) => Object.fromEntries(CONDITION_FIELDS.map((name) => [name, row[name] ?? null]));
	const number = (value) => String(value ?? "").replace(/,/g, "").trim() || null;

	/**
	 * Entering terms, for offers and for changes of a contract. A page adds:
	 * `headerFields` (ids of its entry fields), `termsOf` (the record type its terms belong to), `takenKey` (text about spaces held by others), `payload()` with `terms` in it,
	 * and `sendPreview(terms)`, which asks the server for messages and the schedule.
	 */
	return TermsController.extend("lease.ui.base.TermsEditor", {
		...approvalPlan,
		NO_CHOICES: { companyCodes: [], tenant: null, contractTypes: [], conditionTypes: [], spaces: [], taxCodes: [] },

		canPreview: () => true,
		/** Values every condition added here starts with. */
		newCondition: () => ({}),

		/** The terms as the server expects them. */
		enteredTerms() {
			const { terms: { startDate, endDate, spaces, conditions }, paymentTermKey } = this.getModel("lease").getData();
			return {
				startDate: startDate || null, endDate: endDate || null, paymentTermId: Number(paymentTermKey) || null,
				spaces: spaces.map(({ spaceId, area }) => ({ spaceId, area: number(area) })), conditions: conditions.map(conditionValues)
			};
		},

		/** Several offers may be made for one space. The first one approved gets it. */
		showTaken(taken = []) {
			this.getModel("view").setProperty("/takenText", taken.length
				? this.getText(this.takenKey, [taken.map(({ spaceText, holder }) => (holder ? `${spaceText} (${holder})` : spaceText)).join(", ")]) : "");
		},

		/** From now on, leaving asks first when something was entered. */
		watch() {
			const before = JSON.stringify(this.payload());
			this.watchChanges(() => JSON.stringify(this.payload()) !== before);
		},

		/** Recalculates the schedule shortly after the last change. */
		refresh() {
			clearTimeout(this._timer);
			this._timer = setTimeout(() => this.preview(), PREVIEW_DELAY);
		},

		async preview() {
			const { terms } = this.payload();
			const shown = this._shown;
			this._previewRequest = (this._previewRequest || 0) + 1;
			const request = this._previewRequest;
			// Nothing to calculate yet is not a problem to point out.
			if (!this.canPreview() || !terms.startDate || !terms.endDate || !terms.conditions.length) {
				this.showSchedule({ items: [], totals: null });
				return;
			}
			const view = this.getModel("view");
			view.setProperty("/calculating", true);
			try {
				const result = await this.sendPreview(terms);
				if (shown !== this._shown || request !== this._previewRequest || !view.getProperty("/editing")) return;
				this.showSchedule(result, result.decimals);
				this.showTaken(result.taken);
				this.showPosted?.(result.posted);
			} catch (error) {
				if (shown === this._shown && request === this._previewRequest) this.showError(error);
			} finally {
				if (shown === this._shown && request === this._previewRequest) view.setProperty("/calculating", false);
			}
		},

		clearError(event) {
			const name = event.getSource().getId().split("--").pop();
			this.getModel("view").setProperty(`/errors/${name}`, "");
			return name;
		},

		/** Text that matches no entry of the list is an error, not an empty choice. */
		isChosen(event) {
			const box = event.getSource();
			const name = this.clearError(event);
			const ok = !box.getValue() || Boolean(box.getSelectedKey());
			if (!ok) this.getModel("view").setProperty(`/errors/${name}`, this.getText("badChoice"));
			return ok;
		},

		onTermChange(event) {
			this.clearError(event);
			this.refresh();
		},

		/** Settings of the chosen tenant in this company code. */
		tenant() {
			const tenant = this.getModel("choices").getProperty("/tenant");
			return tenant && String(tenant.key) === this.getModel("lease").getProperty("/partnerKey") ? tenant : null;
		},

		/** Opens the search for a partner or a payment term. What can be chosen depends on the company code. */
		lookUp(resource, field, { canClear = false, onChoose }) {
			const companyCodeId = this.getModel("lease").getProperty("/companyKey");
			openLookup(this, { query: { companyCodeId }, path: `${resource}/${field}`, columns: this.getResource(resource).fields[field].lookup, title: this.getText(`field_${field}`), canClear, onChoose });
		},

		onPaymentTermHelp(event) {
			this.clearError(event);
			const lease = this.getModel("lease");
			this.lookUp(this.termsOf, "paymentTermId", {
				canClear: Boolean(lease.getProperty("/paymentTermKey")),
				onChoose: (entry) => {
					lease.setProperty("/paymentTermKey", entry ? String(entry.key) : "");
					lease.setProperty("/paymentTermText", entry?.text ?? "");
					this.refresh();
				}
			});
		},

		/** Tax codes a new condition of this type starts with. */
		taxesFor(type) {
			const tenant = type?.isTaxable ? this.tenant() : null;
			return { outputTaxCodeId: tenant?.outputTaxCodeId ?? null, withholdingTaxCodeId: tenant?.withholdingTaxCodeId ?? null };
		},

		// ---- Conditions and their texts ---------------------------------------------------

		/** Adds the names a condition shows, taken from the lists. */
		withTexts(row) {
			const { conditionTypes, taxCodes } = this.getModel("choices").getData();
			const type = conditionTypes.find((t) => t.key === row.conditionTypeId);
			const tax = (name) => (row[name] ? taxCodes.find((t) => t.key === row[name])?.text ?? row[`${name}Text`] : null);
			return {
				...row, conditionTypeIdText: type?.text ?? row.conditionTypeIdText, kind: type?.kind ?? row.kind,
				outputTaxCodeIdText: tax("outputTaxCodeId"), withholdingTaxCodeIdText: tax("withholdingTaxCodeId")
			};
		},

		// ---- Spaces -----------------------------------------------------------------------

		onAddSpaces() {
			const used = this.getModel("lease").getProperty("/terms/spaces").map((space) => space.spaceId);
			const { spaces, areaUnit } = this.getModel("choices").getData();
			const model = new JSONModel(spaces.filter((space) => !used.includes(space.key)).map((space) => ({
				...space, title: `${space.spaceName}, ${space.buildingName}`,
				description: this.getText("spaceDetails", [space.text, space.spaceTypeText, space.area ? `${formatter.quantity(space.area)} ${areaUnit}` : this.getText("noArea")]),
				info: !space.rate ? this.getText("noRate")
					: this.getText(space.basis === "per_area" ? "perMonthArea" : "perMonth", [formatter.rate(space.rate), areaUnit])
			})));
			model.setSizeLimit(2000);
			const search = (event) => {
				const value = event.getParameter("value").trim();
				const filters = ["title", "description"].map((path) => new Filter({ path, operator: "Contains", value1: value, caseSensitive: false }));
				event.getParameter("itemsBinding").filter(value ? new Filter({ filters, and: false }) : []);
			};
			const dialog = new SelectDialog({
				title: this.getText("chooseSpaces"), multiSelect: true, rememberSelections: false, growingThreshold: 50, noDataText: this.getText("nothingFound"),
				items: {
					path: "s>/", templateShareable: false,
					template: new StandardListItem({ title: "{s>title}", description: "{s>description}", info: "{s>info}", type: "Active" })
				},
				search, liveChange: search,
				confirm: (event) => {
					const chosen = (event.getParameter("selectedContexts") || []).map((context) => context.getObject());
					if (chosen.length) this.addSpaces(chosen);
					dialog.destroy();
				},
				cancel: () => dialog.destroy()
			});
			dialog.setModel(model, "s");
			this.getView().addDependent(dialog);
			dialog.addStyleClass(this.getOwnerComponent().getContentDensityClass());
			dialog.open();
		},

		/** Adds spaces, each with its asking rent as a condition. */
		addSpaces(chosen) {
			const offer = this.getModel("lease");
			const { spaces, conditions } = offer.getProperty("/terms");
			const rent = this.getModel("choices").getProperty("/conditionTypes").find((type) => type.kind === "rent");
			offer.setProperty("/terms/spaces", spaces.concat(chosen.map(({ key, text, spaceName, buildingName, spaceTypeText, area }) => ({
				spaceId: key, spaceText: text, spaceName, buildingName, spaceTypeText, area: this.plainNumber(area)
			}))));
			const rents = rent ? chosen.filter((space) => space.rate).map((space) => this.withTexts({
				...this.newCondition(), conditionTypeId: rent.key, spaceId: space.key, calculation: space.basis, amount: space.rate, frequency: "monthly", timing: "advance", ...this.taxesFor(rent)
			})) : [];
			offer.setProperty("/terms/conditions", [...rents, ...conditions].sort((a, b) => (a.kind === "rent" ? 0 : 1) - (b.kind === "rent" ? 0 : 1)));
			this.refresh();
		},

		onArea() { this.refresh(); },

		onRemoveSpace(event) {
			const { spaceId, spaceText } = event.getSource().getBindingContext("lease").getObject();
			const offer = this.getModel("lease");
			const { spaces, conditions } = offer.getProperty("/terms");
			const remove = () => {
				offer.setProperty("/terms/conditions", conditions.filter((row) => row.spaceId !== spaceId));
				offer.setProperty("/terms/spaces", spaces.filter((space) => space.spaceId !== spaceId));
				this.refresh();
			};
			if (conditions.some((row) => row.spaceId === spaceId)) this.confirm(this.getText("removeSpaceText", [spaceText]), this.getText("remove"), remove);
			else remove();
		},

		// ---- Conditions -------------------------------------------------------------------

		openCondition(condition, index) {
			const offer = this.getModel("lease");
			const { conditionTypes, taxCodes } = this.getModel("choices").getData();
			const rows = () => offer.getProperty("/terms/conditions");
			const place = (values) => (index < 0 ? [...rows(), values] : rows().map((row, i) => (i === index ? values : row)));
			// Changed terms of a running condition start on the day of the change. Everything before it stays as agreed.
			const original = condition;
			condition = original.current ? { ...original, ...original.current, validTo: original.validTo, current: null } : original;
			const entered = (values, changed) => {
				if (!original.current) return values;
				return changed.some((name) => name !== "validTo") ? values : { ...original, validTo: values.validTo };
			};
			// A type or tax code that is blocked by now stays in the list, or saving would silently change it.
			const keep = (list, key, text) => (!key || list.some((entry) => entry.key === key) ? list : [{ key, text, kind: condition.kind }, ...list]);
			const taxes = (kind, name) => [{ key: "none", text: this.getText("none") }, ...keep(taxCodes.filter((t) => t.kind === kind), condition[name], condition[`${name}Text`])];
			openConditionDialog(this, {
				condition, isNew: index < 0, taxesFor: (type) => this.taxesFor(type),
				choices: {
					conditionTypes: keep(conditionTypes, condition.conditionTypeId, condition.conditionTypeIdText),
					spaces: [{ key: "none", text: this.getText("allSpaces") }, ...offer.getProperty("/terms/spaces").map((s) => ({ key: s.spaceId, text: `${s.spaceText} – ${s.spaceName}` }))],
					outputTaxes: taxes("output", "outputTaxCodeId"), withholdingTaxes: taxes("withholding", "withholdingTaxCodeId")
				},
				check: async (values, changed) => {
					const { terms } = this.payload();
					const position = index < 0 ? rows().length : index;
					const conditions = place(entered(values, changed)).map(conditionValues);
					const { errors } = await this.sendPreview({ ...terms, conditions });
					const prefix = `conditions.${position}.`;
					return Object.fromEntries(Object.entries(errors).filter(([name]) => name.startsWith(prefix)).map(([name, message]) => [name.slice(prefix.length), message]));
				},
				onDone: (values, changed) => {
					offer.setProperty("/terms/conditions", place(this.withTexts(entered(values, changed))));
					this.refresh();
				}
			});
		},

		onAddCondition() {
			this.openCondition({ ...this.newCondition(), calculation: "per_area", frequency: "monthly", timing: "advance", escalationCompounds: true }, -1);
		},

		onEditCondition(event) {
			const context = event.getSource().getBindingContext("lease");
			if (context.getObject().isOver) return;
			this.openCondition(context.getObject(), Number(context.getPath().split("/").pop()));
		},

		onRemoveCondition(event) {
			const index = Number(event.getSource().getBindingContext("lease").getPath().split("/").pop());
			const offer = this.getModel("lease");
			offer.setProperty("/terms/conditions", offer.getProperty("/terms/conditions").filter((_, i) => i !== index));
			this.refresh();
		},

		// ---- Messages ---------------------------------------------------------------------

		/** Shows messages where they belong. Those without a place on the page open as a dialog. */
		showErrors(error) {
			const rest = this.markRows(error.fields || {});
			const view = this.getModel("view");
			view.setProperty("/errors", Object.fromEntries(this.headerFields.filter((name) => rest[name]).map((name) => [name, rest[name]])));
			const page = this.byId("objectPage");
			const field = this.headerFields.find((name) => rest[name]);
			if (field) {
				page.setSelectedSection(this.byId("terms"));
				if (view.getProperty("/editing")) this.byId(field).focus();
			} else if (Object.keys(error.fields || {}).some((name) => name.startsWith("spaces"))) page.setSelectedSection(this.byId("spaces"));
			else if (Object.keys(error.fields || {}).length) page.setSelectedSection(this.byId("conditions"));
			const elsewhere = Object.entries(rest).filter(([name]) => !this.headerFields.includes(name));
			if (!view.getProperty("/editing") || !Object.keys(error.fields || {}).length) this.showError({ ...error, message: error.message, fields: rest });
			else if (elsewhere.length) this.showError({ status: error.status, message: error.message, fields: Object.fromEntries(elsewhere) });
		}
	});
});

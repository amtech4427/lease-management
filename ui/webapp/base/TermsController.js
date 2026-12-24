sap.ui.define([
	"lease/ui/base/BaseController",
	"lease/ui/base/api",
	"lease/ui/model/assign",
	"lease/ui/model/formatter",
	"sap/ui/model/json/JSONModel"
], (BaseController, api, assign, formatter, JSONModel) => {
	"use strict";

	const nothing = () => {};

	/** What the pages of offers, contracts and their changes share: spaces, conditions and the payment schedule, in the model "lease". */
	return BaseController.extend("lease.ui.base.TermsController", {
		createModels(names) {
			for (const name of names) {
				const model = new JSONModel({});
				// Schedules and lists of partners are longer than UI5's limit of 100.
				model.setSizeLimit(20000);
				this.setModel(model, name);
			}
		},

		plainNumber: (value) => (value ? String(value).replace(/\.?0+$/, "") : ""),

		showSchedule({ items, totals, errors }, decimals) {
			const { terms } = this.getModel("lease").getData();
			const money = (value) => formatter.money(value, decimals);
			this.getModel("schedule").setData({
				hasPosted: items.some((item) => item.journalId),
				items: items.map((item) => {
					const name = item.conditionName;
					const kind = { advance_applied: "advanceApplied", advance_returned: "advanceReturned" }[item.itemKind];
					return {
						journalId: item.journalId, due: formatter.date(item.dueDate), name: kind ? this.getText(kind, [name]) : name,
						period: item.periodFrom === item.periodTo ? "" : formatter.period(item.periodFrom, item.periodTo),
						net: money(item.net), tax: money(item.tax), withholding: money(item.withholding), toCollect: money(item.toCollect)
					};
				})
			});
			assign(this.getModel("view"), {
				totals: { rent: money(totals?.rent), firstBilling: money(totals?.firstBilling) },
				totalsList: totals ? [["colNet", totals.net], ["colTax", totals.tax], ["colWithholding", totals.withholding], ["colToCollect", totals.toCollect], ["schedulePlusDeposit", totals.deposit]]
					.filter(([, value]) => value !== null).map(([key, value]) => ({ label: this.getText(key), value: money(value) })) : [],
				periodText: terms.startDate && terms.endDate ? `${formatter.date(terms.startDate)} – ${formatter.date(terms.endDate)}` : "–"
			});
			this.markRows(errors || {});
		},

		/** Puts messages on the rows they belong to. Returns those that belong to no row. */
		markRows(errors) {
			const offer = this.getModel("lease");
			const rest = { ...errors };
			for (const part of ["spaces", "conditions"]) {
				offer.setProperty(`/terms/${part}`, offer.getProperty(`/terms/${part}`).map((row, i) => {
					const own = Object.keys(errors).filter((name) => name.startsWith(`${part}.${i}.`));
					own.forEach((name) => delete rest[name]);
					return { ...row, error: own.map((name) => (part === "spaces" ? errors[name] : `${this.getText(`field_${name.split(".")[2]}`)}: ${errors[name]}`)).join("\n") };
				}));
			}
			const first = Object.values(errors);
			this.getModel("view").setProperty("/scheduleError", first.length
				? this.getText("scheduleErrors", [first[0] + (first.length > 1 ? ` (${this.getText("scheduleMore", [first.length - 1])})` : "")]) : "");
			return rest;
		},

		// ---- Rows in words ----------------------------------------------------------------

		areaText(value) { return value ? `${formatter.quantity(value)} ${this.getSession().getProperty("/areaUnit")}` : "–"; },

		conditionPlace(row) {
			if (!row || row.calculation === "rent_months") return "";
			const { spaces } = this.getModel("lease").getProperty("/terms");
			return row.spaceId ? spaces.find((space) => space.spaceId === row.spaceId)?.spaceText ?? "" : this.getText("allSpaces");
		},

		conditionAmount(row) {
			if (!row) return "";
			if (row.isHidden) return this.getText("notInRole");
			if (row.calculation === "rent_months") return this.getText("monthsOfRent", [formatter.quantity(row.amount)]);
			const amount = formatter.rate(row.amount);
			const unit = this.getSession().getProperty("/areaUnit");
			const perArea = row.calculation === "per_area";
			if (row.frequency === "one_time") return perArea ? this.getText("perArea", [amount, unit]) : amount;
			const text = perArea ? this.getText("perMonthArea", [amount, unit]) : this.getText("perMonth", [amount]);
			// In a change, a running condition also shows what its increases have made of it by the first day.
			const reached = row.current && formatter.rate(row.current.amount);
			return reached && reached !== amount ? `${text}\n${this.getText("reachedText", [reached, formatter.date(row.current.validFrom)])}` : text;
		},

		conditionBilling(row) {
			if (!row) return "";
			const repeats = row.frequency !== "one_time";
			const lines = [repeats
				? this.getText("billingText", [this.getText(`enum_frequency_${row.frequency}`), this.getText(`enum_timing_${row.timing || "advance"}`).toLowerCase()])
				: this.getText("enum_frequency_one_time")];
			if (repeats && row.billingDay) lines.push(this.getText("dayText", [row.billingDay]));
			if (row.validFrom) lines.push(this.getText("fromText", [formatter.date(row.validFrom)]));
			if (repeats && row.validTo) lines.push(this.getText("toText", [formatter.date(row.validTo)]));
			if (repeats && Number(row.freeMonths) > 0) lines.push(this.getText("freeText", [row.freeMonths]));
			if (row.applyTo) lines.push(this.getText(row.applyTo === "first" ? "applyFirstText" : "applyLastText", [row.applyMonths]));
			return lines.join("\n");
		},

		conditionIncrease(row) {
			if (!row?.escalationKind || row.frequency === "one_time") return "–";
			if (row.isHidden) return this.getText("notInRole");
			const by = formatter.quantity(row.escalationValue);
			const text = this.getText("increaseText", [row.escalationKind === "percent" ? `${by}%` : by, row.escalationEveryMonths]);
			return row.firstIncreaseOn ? `${text}\n${this.getText("firstIncreaseText", [formatter.date(row.firstIncreaseOn)])}` : text;
		},

		conditionTax(row) {
			const code = (text) => text?.split(" – ")[0];
			return row ? [code(row.outputTaxCodeIdText), code(row.withholdingTaxCodeIdText)].filter(Boolean).join(", ") || "–" : "";
		},

		stepText(status) { return status ? this.getText(`enum_stepStatus_${status}`) : ""; },

		onOpenJournal(event) {
			const { journalId } = event.getSource().getBindingContext("schedule").getObject();
			if (this.getResource("journals")) this.getRouter().navTo("journal", { id: journalId });
		},

		/** Opens a printed page in a new tab. */
		openPrint(path) { api.openPage(path); },

		// The tables name these handlers. Pages that only show terms never run them.
		onAddSpaces: nothing, onRemoveSpace: nothing, onArea: nothing, onAddCondition: nothing, onEditCondition: nothing, onRemoveCondition: nothing
	});
});

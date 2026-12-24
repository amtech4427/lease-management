sap.ui.define([
	"lease/ui/base/api",
	"lease/ui/model/report",
	"sap/m/DateRangeSelection",
	"sap/m/HBox",
	"sap/m/Input",
	"sap/m/MultiComboBox",
	"sap/m/MultiInput",
	"sap/m/Select",
	"sap/m/Token",
	"sap/m/VBox",
	"sap/ui/core/Item",
	"sap/ui/core/format/DateFormat",
	"sap/ui/core/format/NumberFormat"
], (api, report, DateRangeSelection, HBox, Input, MultiComboBox, MultiInput, Select, Token, VBox, Item, DateFormat, NumberFormat) => {
	"use strict";

	const iso = DateFormat.getDateInstance({ pattern: "yyyy-MM-dd" });
	const number = NumberFormat.getFloatInstance({ maxFractionDigits: 4 });

	/** Choices the server listed: statuses, yes or no. */
	const choices = (bundle, field, filter, onChange) => new MultiComboBox({
		width: "100%", placeholder: bundle.getText("filterAny"), selectedKeys: filter.values,
		items: (field.values ?? ["true", "false"]).map((key) => new Item({ key, text: report.valueText(bundle, field, key) })),
		selectionFinish: (event) => onChange({ ...filter, values: event.getSource().getSelectedKeys() })
	});

	/** Entries such as tenants. The server searches them, because there can be thousands. */
	function entries(controller, bundle, source, field, filter, onChange) {
		const query = (more) => `api/reports/values?${controller.companyQuery({ source, field: field.field, ...more })}`;
		let request = 0;
		const input = new MultiInput({
			width: "100%", placeholder: bundle.getText("filterAny"), showValueHelp: false, showSuggestion: true, startSuggestion: 0, filterSuggests: false, autocomplete: false,
			async suggest(event) {
				const search = event.getParameter("suggestValue");
				request += 1;
				const mine = request;
				try {
					const { items } = await api.get(query(search ? { search } : {}));
					if (mine !== request || input.isDestroyed()) return;
					input.destroySuggestionItems();
					const chosen = input.getTokens().map((token) => token.getKey());
					items.filter(({ key }) => !chosen.includes(key)).forEach(({ key, text }) => input.addSuggestionItem(new Item({ key, text })));
				} catch (error) {
					controller.showError(error);
				}
			},
			tokenUpdate(event) {
				const { type, addedTokens, removedTokens } = event.getParameters();
				const keys = input.getTokens().map((token) => token.getKey());
				const removed = removedTokens.map((token) => token.getKey());
				onChange({ ...filter, values: type === "added" ? [...new Set([...keys, ...addedTokens.map((token) => token.getKey())])] : keys.filter((key) => !removed.includes(key)) });
			}
		});
		const show = (items) => { if (!input.isDestroyed()) input.setTokens(items.map(({ key, text }) => new Token({ key, text }))); };
		if (field.type === "text") show(filter.values.map((key) => ({ key, text: key })));
		// The saved entries are shown whatever company codes are chosen: they filter all the same.
		else if (filter.values.length) api.get(`api/reports/values?${new URLSearchParams({ source, field: field.field, keys: filter.values.join(",") })}`).then(({ items }) => show(items), (error) => controller.showError(error));
		return input;
	}

	/** A period that moves with the calendar, or two fixed dates. */
	function dates(bundle, periods, filter, onChange) {
		let current = filter;
		const day = (value) => (value ? new Date(`${value}T00:00:00`) : null);
		const range = new DateRangeSelection({
			width: "100%", visible: filter.op === "range" && Boolean(filter.from || filter.to), dateValue: day(filter.from), secondDateValue: day(filter.to),
			change(event) {
				if (!event.getParameter("valid")) { range.setValueState("Error"); return; }
				range.setValueState("None");
				const [from, to] = [range.getDateValue(), range.getSecondDateValue()].map((value) => (value ? iso.format(value) : null));
				current = { field: filter.field, op: "range", from, to };
				onChange(current);
			}
		});
		const select = new Select({
			width: "100%", selectedKey: filter.op === "period" ? filter.period : range.getVisible() ? "range" : "any",
			items: [["any", "filterAny"], ["range", "filterRange"], ...periods.map((p) => [p, `period_${p}`])].map(([key, text]) => new Item({ key, text: bundle.getText(text) })),
			change() {
				const key = select.getSelectedKey();
				range.setVisible(key === "range");
				current = key === "any" || key === "range" ? { field: filter.field, op: "range", from: null, to: null } : { field: filter.field, op: "period", period: key };
				if (key === "range") range.setValue("");
				onChange(current);
			}
		});
		return new VBox({ items: [select, range] });
	}

	function numbers(bundle, filter, onChange) {
		const current = { ...filter };
		const input = (side, text) => new Input({
			placeholder: bundle.getText(text), value: current[side] ? number.format(current[side]) : "", textAlign: "End", 
			change(event) {
				const box = event.getSource();
				const value = event.getParameter("value").trim();
				const parsed = value === "" ? null : number.parse(value, { parseAsString: true });
				const isWrong = Number.isNaN(Number(parsed));
				box.setValueState(isWrong ? "Error" : "None").setValueStateText(isWrong ? bundle.getText("filterNumber") : "");
				if (isWrong) return;
				current[side] = parsed === null ? null : String(parsed);
				onChange({ ...current });
			}
		});
		return new HBox({ columnGap: "0.5rem", items: [input("from", "filterFrom"), input("to", "filterTo")] });
	}

	return {
		/** What a new filter starts with: nothing is left out. */
		empty: (name, type) => (type === "date" || report.NUMBERS.includes(type) ? { field: name, op: "range", from: null, to: null } : { field: name, op: "in", values: [] }),

		/**
		 * The control to fill in one filter.
		 * @param {object} options.meta what api/reports/sources says
		 * @param {function} options.onChange gets the whole new filter
		 */
		create(controller, { meta, source, filter, onChange }) {
			const bundle = controller.getOwnerComponent().getModel("i18n").getResourceBundle();
			const field = { field: filter.field, ...meta.sources[source].fields[filter.field] };
			if (field.type === "date") return dates(bundle, meta.periods, filter, onChange);
			if (report.NUMBERS.includes(field.type)) return numbers(bundle, filter, onChange);
			return field.type === "enum" || field.type === "bool" ? choices(bundle, field, filter, onChange) : entries(controller, bundle, source, field, filter, onChange);
		}
	};
});

sap.ui.define(["lease/ui/model/formatter", "sap/ui/core/format/DateFormat"], (formatter, DateFormat) => {
	"use strict";

	const month = DateFormat.getDateInstance({ pattern: "MMM yyyy" });
	const NUMBERS = ["money", "area", "int"];

	/** Everything reports say in words. `bundle` holds the interface texts. */
	const report = {
		NUMBERS,

		/** Reports mix fields of several records, so some have a fuller name here than on a page about one. */
		fieldText: (bundle, name) => bundle.getText(bundle.hasText(`report_${name}`) ? `report_${name}` : `field_${name}`),

		/** A value of a row or column heading. */
		valueText(bundle, { field, grain, type }, value) {
			if (value === null || value === undefined) return bundle.getText("reportEmpty");
			if (type === "enum") return bundle.getText(`enum_${field}_${value}`);
			if (type === "bool") return bundle.getText(value === "true" ? "yes" : "no");
			if (type !== "date") return String(value);
			const [year, monthNo] = value.split("-");
			if (grain === "year") return year;
			if (grain === "quarter") return `Q${Math.ceil(Number(monthNo) / 3)} ${year}`;
			return grain === "month" ? month.format(new Date(Number(year), Number(monthNo) - 1, 1)) : formatter.date(value);
		},

		columnText(bundle, { field, fn }) {
			const name = report.fieldText(bundle, field);
			return field === "records" || fn === "sum" ? name : `${name} (${bundle.getText(`fn_${fn}`)})`;
		},

		/** Turns a result from the server into what `ReportTable` shows. */
		content(bundle, { definition, columns, rows, total, decimals }, sources, addressOf) {
			const { across, values } = definition;
			const dimensions = columns.filter((c) => c.kind === "dimension");
			const numbers = columns.map((c) => c.kind === "value" && c.type !== "date");
			const first = dimensions.map((c) => ({ text: report.fieldText(bundle, c.field) }));
			const valueHeads = columns.slice(dimensions.length).map((c) => ({ text: report.columnText(bundle, c), isNumber: c.type !== "date" }));

			let heads = [[...first, ...valueHeads]];
			if (across) {
				// One heading per column value. With several values a second line names each of them.
				const groups = [];
				const type = sources[definition.source].fields[across.field].type;
				for (let i = dimensions.length; i < columns.length; i += values.length) {
					const { isTotal, across: at } = columns[i];
					groups.push({ text: isTotal ? bundle.getText("reportTotal") : report.valueText(bundle, { ...across, type }, at), colSpan: values.length, isNumber: true });
				}
				heads = values.length > 1 ? [[...first.map((c) => ({ ...c, rowSpan: 2 })), ...groups], valueHeads] : [[...first, ...groups]];
			}

			const cell = (value, column, i, kind) => {
				if (kind !== "row" && i === 0 && column.kind === "dimension") {
					return kind === "total" ? bundle.getText("reportTotal") : `${bundle.getText("reportTotal")}: ${report.valueText(bundle, column, value)}`;
				}
				if (column.kind === "dimension") return kind !== "row" && value === null ? "" : report.valueText(bundle, column, value);
				if (value === null) return "";
				if (column.type === "money") return formatter.money(value, decimals);
				return formatter.value((key) => bundle.getText(key), column.field, { type: column.type }, value);
			};
			const line = ({ kind, cells, links }) => ({
				kind, cells: cells.map((value, i) => cell(value, columns[i], i, kind)),
				links: links?.map((recordId, i) => (recordId ? { resource: columns[i].to, recordId, href: addressOf(columns[i].to, recordId) } : null))
			});
			return { heads, numbers, rows: [...rows.map(line), ...(total ? [line(total)] : [])] };
		},

		/** A filter in a few words. */
		filterText(bundle, { type, field }, { op, values = [], from, to, period }) {
			if (op === "period") return bundle.getText(`period_${period}`);
			if (op === "in") {
				if (!values.length) return bundle.getText("filterAny");
				return type === "enum" || type === "bool" ? values.map((v) => report.valueText(bundle, { type, field }, v)).join(", ") : bundle.getText("chosenCount", [values.length]);
			}
			const text = (value) => (value ? (type === "date" ? formatter.date(value) : formatter.quantity(value)) : "…");
			return from || to ? `${text(from)} – ${text(to)}` : bundle.getText("filterAny");
		}
	};
	return report;
});

sap.ui.define([
	"sap/m/Column",
	"sap/m/Link",
	"sap/m/ObjectIdentifier",
	"sap/m/ObjectStatus",
	"sap/m/Text",
	"lease/ui/model/formatter"
], (Column, Link, ObjectIdentifier, ObjectStatus, Text, formatter) => {
	"use strict";

	const NUMBERS = ["int", "decimal", "area", "percent"];
	const isTitle = (name) => name === "name" || name === "displayName";

	/** Fields shown with a color and an icon, and never hidden on a small screen. */
	const STATUS = {
		isBlocked: [formatter.statusState, formatter.statusIcon],
		offerStatus: [formatter.offerState, formatter.offerIcon],
		contractStatus: [formatter.contractState, formatter.contractIcon],
		permitStatus: [formatter.permitState, formatter.permitIcon],
		spaceStatus: [formatter.spaceState, formatter.spaceIcon],
		allocationKind: [formatter.spaceState, formatter.spaceIcon],
		erpStatus: [formatter.erpState, formatter.erpIcon],
		exportStatus: [formatter.erpState, formatter.erpIcon]
	};
	const statusCell = (controller, resource, name, model, state, icon) => new ObjectStatus({
		text: { path: `${model}>`, formatter: (row) => (row ? controller.display(resource, name, row) : "") },
		state: { path: `${model}>${name}`, formatter: state },
		icon: { path: `${model}>${name}`, formatter: icon }
	});

	/** A currency right after an amount is written beside it, not in a column of its own. */
	const hasCurrency = (resource, names, i) => names[i + 1] === "currencyCode" && resource.fields[names[i]].type === "decimal";
	const shown = (resource, names) => names.filter((name, i) => !(i > 0 && hasCurrency(resource, names, i - 1)));

	/** The records a column can open, as { to, key }: what the list says, or the target of the field itself. */
	const targetsOf = (controller, resource, name) => resource.links?.[name] ?? (resource.fields[name].to && controller.getResource(resource.fields[name].to)?.page ? [{ to: resource.fields[name].to, key: name }] : []);
	const targetIn = (targets, row) => targets.find(({ key }) => row?.[key]);

	/** Table columns and cells for the fields a list shows. The first column stays visible on phones. */
	return {
		STATUS,

		columns: (controller, resource, names) => shown(resource, names).map((name, index) => new Column({
			header: new Text({ text: controller.getText(`field_${name}`) }),
			hAlign: NUMBERS.includes(resource.fields[name].type) ? "End" : "Begin",
			...(index === 0 || STATUS[name] ? {} : { minScreenWidth: "Tablet", demandPopin: true })
		})),

		cells(controller, resource, names, model) {
			return shown(resource, names).map((name) => {
				const withCurrency = hasCurrency(resource, names, names.indexOf(name));
				if (STATUS[name]) return statusCell(controller, resource, name, model, ...STATUS[name]);
				const targets = targetsOf(controller, resource, name);
				const open = (event) => {
					const row = event.getSource().getBindingContext(model).getObject();
					const target = targetIn(targets, row);
					if (target) controller.openRecordOf(target.to, row[target.key]);
				};
				if (isTitle(name)) return new ObjectIdentifier({ title: `{${model}>${name}}`, text: resource.fields.code ? `{${model}>code}` : "", titleActive: targets.length > 0, titlePress: open });
				if (targets.length) return new Link({ text: { path: `${model}>`, formatter: (row) => (row ? controller.display(resource, name, row) : "") }, enabled: { path: `${model}>`, formatter: (row) => Boolean(targetIn(targets, row)) }, wrapping: true, press: open });
				return new Text({
					// Half an amount or date on a second line is hard to read.
					wrapping: ![...NUMBERS, "date"].includes(resource.fields[name].type),
					text: { path: `${model}>`, formatter: (row) => (row ? `${withCurrency && row.currencyCode && row[name] !== null ? `${row.currencyCode} ` : ""}${controller.display(resource, name, row)}` : "") }
				});
			});
		}
	};
});

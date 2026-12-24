sap.ui.define([
	"sap/ui/core/format/NumberFormat",
	"sap/ui/core/format/DateFormat"
], (NumberFormat, DateFormat) => {
	"use strict";

	const amount = NumberFormat.getFloatInstance({ minFractionDigits: 2, maxFractionDigits: 4 });
	const area = NumberFormat.getFloatInstance({ minFractionDigits: 2, maxFractionDigits: 2 });
	const whole = NumberFormat.getIntegerInstance({ groupingEnabled: true });
	const dateTime = DateFormat.getDateTimeInstance({ style: "medium" });
	const date = DateFormat.getDateInstance({ style: "medium" });
	const month = DateFormat.getDateInstance({ format: "yMMM" });
	const isoDate = DateFormat.getDateInstance({ pattern: "yyyy-MM-dd", strictParsing: true });
	const quantity = NumberFormat.getFloatInstance({ maxFractionDigits: 4 });
	const moneyFormats = {};
	const money = (decimals) => (moneyFormats[decimals] ??= NumberFormat.getFloatInstance({ minFractionDigits: decimals, maxFractionDigits: decimals }));
	const isEmpty = (value) => value === undefined || value === null || value === "";

	// Years and levels are whole numbers but not quantities, so they get no thousands separator.
	const NOT_QUANTITIES = ["yearBuilt", "level", "stepNo"];

	return {
		/** Today by the clock of this computer, as dates are sent. */
		today: () => { const now = new Date(); return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-"); },
		dateTime: (value) => (value ? dateTime.format(new Date(value)) : ""),
		orDash: (value) => (isEmpty(value) ? "–" : String(value)),
		statusState: (isBlocked) => (isBlocked ? "Error" : "Success"),
		statusIcon: (isBlocked) => (isBlocked ? "sap-icon://locked" : "sap-icon://sys-enter-2"),
		offerState: (status) => ({
			open: "Information", submitted: "Information", returned: "Warning", expired: "Warning", approved: "Success", accepted: "Success", rejected: "Error", withdrawn: "Error"
		})[status] || "None",
		offerIcon: (status) => ({
			draft: "sap-icon://edit", open: "sap-icon://pending", submitted: "sap-icon://paper-plane", returned: "sap-icon://undo", expired: "sap-icon://history", approved: "sap-icon://accept",
			accepted: "sap-icon://complete", converted: "sap-icon://signature", rejected: "sap-icon://decline", withdrawn: "sap-icon://decline"
		})[status] || "",
		changeState: (status) => ({ submitted: "Information", returned: "Warning", approved: "Success", active: "Success", rejected: "Error", cancelled: "Error" })[status] || "None",
		changeIcon: (status) => ({
			draft: "sap-icon://edit", submitted: "sap-icon://paper-plane", returned: "sap-icon://undo", approved: "sap-icon://accept", active: "sap-icon://complete",
			rejected: "sap-icon://decline", cancelled: "sap-icon://decline"
		})[status] || "",
		/** `versionStatus` says how far the approval of a draft is. Lists send that as the status already. */
		contractState: (status, versionStatus) => ({ submitted: "Information", returned: "Warning", approved: "Success", active: "Success", cancelled: "Error" })[status === "draft" && versionStatus ? versionStatus : status] || "None",
		contractIcon: (status, versionStatus) => ({ draft: "sap-icon://edit", submitted: "sap-icon://paper-plane", returned: "sap-icon://undo", approved: "sap-icon://accept", active: "sap-icon://accept", expired: "sap-icon://history", terminated: "sap-icon://locked", cancelled: "sap-icon://decline" })[status === "draft" && versionStatus ? versionStatus : status] || "",
		permitState: (status) => ({ valid: "Success", expiring: "Warning", expired: "Error" })[status] || "None",
		permitIcon: (status) => ({
			valid: "sap-icon://accept", expiring: "sap-icon://pending", expired: "sap-icon://alert", replaced: "sap-icon://history", closed: "sap-icon://locked"
		})[status] || "",
		spaceState: (status) => (status === "reserved" ? "Warning" : "None"),
		spaceIcon: (status) => ({
			leased: "sap-icon://signature", reserved: "sap-icon://pending", unavailable: "sap-icon://wrench", vacant: "sap-icon://key"
		})[status] || "",
		erpState: (status) => ({ sent: "Information", accepted: "Success", rejected: "Error" })[status] || "None",
		erpIcon: (status) => ({
			open: "sap-icon://pending", sent: "sap-icon://paper-plane", accepted: "sap-icon://accept", rejected: "sap-icon://alert", cancelled: "sap-icon://decline", not_needed: "sap-icon://less"
		})[status] || "",
		fileSize: (bytes) => (bytes === undefined ? "" : bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`),
		initials: (name) => (name || "").split(/\s+/).map((word) => word[0]).slice(0, 2).join("").toUpperCase(),

		/** Money with the decimals of its currency. */
		money: (value, decimals = 2, currency = "") => (isEmpty(value) ? "–" : `${currency} ${money(decimals).format(value)}`.trim()),
		/** A rate or area without zeros that carry no meaning. */
		quantity: (value) => (isEmpty(value) ? "–" : quantity.format(value)),
		rate: (value) => (isEmpty(value) ? "–" : amount.format(value)),
		date: (value) => (value ? date.format(isoDate.parse(value)) : "–"),
		/** A whole calendar month by its name, any other period by its first and last day. */
		period(from, to) {
			const [first, last] = [isoDate.parse(from), isoDate.parse(to)];
			const isMonth = first.getDate() === 1 && last.getTime() === new Date(first.getFullYear(), first.getMonth() + 1, 0).getTime();
			return isMonth ? month.format(first) : `${date.format(first)} – ${date.format(last)}`;
		},

		/**
		 * A stored value as people read it.
		 * @param {function} getText looks up interface texts
		 * @param {string} name field name
		 * @param {object} field its description from the server
		 * @param {*} value stored value; for references, the text the server sent along
		 */
		value(getText, name, field, value) {
			if (field?.type === "bool") {
				if (name === "isBlocked") return getText(value ? "statusBlocked" : "statusActive");
				return getText(value ? "yes" : "no");
			}
			if (isEmpty(value)) return "–";
			switch (field?.type) {
				case "int": return NOT_QUANTITIES.includes(name) ? String(value) : whole.format(value);
				case "decimal": return amount.format(value);
				case "area": return area.format(value);
				case "percent": return `${value}%`;
				case "date": return date.format(isoDate.parse(value));
				case "enum": return getText(`enum_${name}_${value}`);
				default: return String(value);
			}
		}
	};
});

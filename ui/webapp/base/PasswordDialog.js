sap.ui.define([
	"sap/m/Button",
	"sap/m/Dialog",
	"sap/m/Input",
	"sap/m/Label",
	"sap/m/Text",
	"sap/m/VBox"
], (Button, Dialog, Input, Label, Text, VBox) => {
	"use strict";

	const MIN_LENGTH = 12;

	/**
	 * Asks for a new password, twice when the user chooses their own.
	 * @param {object} controller page controller
	 * @param {object} options
	 * @param {boolean} [options.own] the user's own password, which needs the current one
	 * @param {function} [options.onCancel] what Cancel does; it closes the dialog when left out
	 */
	return (controller, { title, intro, newLabel, own = false, send, onDone, onCancel, cancelText }) => {
		const text = (key) => controller.getText(key);
		const field = (label, autocomplete) => {
			const input = new Input({ type: "Password", width: "100%", submit: () => save() });
			// Tells the browser's password manager which field is which.
			input.addEventDelegate({ onAfterRendering: () => input.getFocusDomRef()?.setAttribute("autocomplete", autocomplete) });
			return { input, items: [new Label({ text: label, required: true, labelFor: input }).addStyleClass("sapUiSmallMarginTop"), input] };
		};
		const fields = {
			...(own ? { current: field(text("currentPassword"), "current-password") } : {}),
			password: field(newLabel || text("newPassword"), "new-password"),
			...(own ? { repeat: field(text("repeatPassword"), "new-password") } : {})
		};
		const value = (name) => fields[name]?.input.getValue() ?? "";
		const mark = (errors) => {
			for (const [name, { input }] of Object.entries(fields)) input.setValueState(errors[name] ? "Error" : "None").setValueStateText(errors[name] || "");
			const first = Object.keys(fields).find((name) => errors[name]);
			if (first) fields[first].input.focus();
			return Boolean(first);
		};

		const save = async () => {
			const errors = {};
			if (own && !value("current")) errors.current = text("requiredField");
			if (value("password").length < MIN_LENGTH) errors.password = text("passwordShort");
			else if (own && value("password") !== value("repeat")) errors.repeat = text("passwordsDiffer");
			if (mark(errors)) return;
			dialog.setBusy(true);
			try {
				await send({ current: value("current"), password: value("password") });
				dialog.close();
				onDone();
			} catch (error) {
				if (!mark(error.fields || {})) controller.showError(error);
			} finally {
				if (!dialog.isDestroyed()) dialog.setBusy(false);
			}
		};
		const cancel = () => (onCancel ? onCancel() : dialog.close());

		const dialog = new Dialog({
			title, contentWidth: "26rem", busyIndicatorDelay: 200,
			content: new VBox({ items: [new Text({ text: intro }), ...Object.values(fields).flatMap(({ items }) => items)] }).addStyleClass("sapUiSmallMargin"),
			beginButton: new Button({ text: text("save"), type: "Emphasized", press: save }),
			endButton: new Button({ text: cancelText || text("cancel"), press: cancel }),
			escapeHandler: (promise) => { promise.reject(); if (!onCancel) dialog.close(); },
			afterClose: () => dialog.destroy()
		});
		controller.getView().addDependent(dialog);
		dialog.addStyleClass(controller.getOwnerComponent().getContentDensityClass());
		dialog.open();
	};
});

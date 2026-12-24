sap.ui.define([
	"sap/ui/test/Opa5", "sap/ui/test/actions/EnterText", "sap/ui/test/opaQunit", "lease/test/steps"
], (Opa5, EnterText, opaTest, steps) => {
	"use strict";
	/* global QUnit */

	const NEW_PASSWORD = "another-test-password";
	const opa = new Opa5();
	const isField = (input, label) => input.getLabels().some((l) => l.getText() === label);
	const fill = (label, text) => opa.waitFor({
		controlType: "sap.m.Input", searchOpenDialogs: true, matchers: (input) => isField(input, label),
		actions: new EnterText({ text }), errorMessage: `No field "${label}"`
	});
	const seeError = (label, text) => opa.waitFor({
		controlType: "sap.m.Input", searchOpenDialogs: true,
		matchers: (input) => isField(input, label) && input.getValueState() === "Error" && input.getValueStateText().includes(text),
		success: () => Opa5.assert.ok(true, `${label} is marked`), errorMessage: `No error on "${label}"`
	});

	QUnit.module("Changing your own password");
	opaTest("points out passwords that differ", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
		steps.pressId("App", "avatar");
		steps.pressButton("Change password", true);
		fill("Current password", "not-the-password");
		fill("New password", NEW_PASSWORD);
		fill("Repeat new password", "something-different");
		steps.pressInDialog("Save");
		seeError("Repeat new password", "not the same");
	});
	opaTest("refuses a wrong current password", () => {
		fill("Repeat new password", NEW_PASSWORD);
		steps.pressInDialog("Save");
		seeError("Current password", "");
	});
	opaTest("changes the password, and only the new one works", () => {
		fill("Current password", window.testUser.password);
		steps.pressInDialog("Save");
		steps.noDialog();
		// Signing out reloads the page and would restart the tests, so the sign-in service is asked directly.
		steps.then(() => {
			const signIn = (password) => fetch("/api/login", {
				method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: window.testUser.email, password })
			}).then((response) => response.status);
			opa.iWaitForPromise(signIn(window.testUser.password).then(async (old) => {
				Opa5.assert.strictEqual(old, 401, "the old password is refused");
				Opa5.assert.strictEqual(await signIn(NEW_PASSWORD), 200, "the new password works");
			}));
		});
		steps.stop();
	});
});

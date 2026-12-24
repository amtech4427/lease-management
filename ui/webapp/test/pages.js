sap.ui.define([
	"sap/ui/test/opaQunit", "lease/test/steps", "lease/test/everyPage"
], (opaTest, steps, everyPage) => {
	"use strict";
	/* global QUnit */

	QUnit.module("Administrator opening every page");
	opaTest("signs in", () => {
		steps.start();
		steps.signIn();
		steps.seeHome();
	});
	everyPage(["permits", "permit-types", "buildings", "offers", "contracts", "spaces", "partners", "charts-of-accounts", "gl-accounts", "profit-centers", "cost-centers", "account-determinations", "posting-runs", "journals", "payment-terms", "tax-codes", "company-codes", "space-types", "measurement-types", "contract-types", "condition-types", "workflows", "document-templates", "users", "roles"]);
	opaTest("returns to the start page", () => {
		steps.goTo("#/");
		steps.seeHome();
		steps.stop();
	});
});

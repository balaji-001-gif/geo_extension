// Copyright (c) 2025, sudo potito and contributors
// Geo Extension — Web Address Integration
// Adds cascading State/City/County dropdowns to website-side address forms
// (webshop cart dialogs, web forms, etc.)

(function () {
	"use strict";

	const LEVEL_FIELDS = ["state", "county", "city"];
	const GEO_API = {
		get_levels: "geo_extension.geo_extension.locations.get_levels",
		get_options: "geo_extension.geo_extension.locations.get_level_options",
	};

	// ---------- State ----------
	let _geo = { mode: "freeform", levels: [], map: {} };

	// ---------- API helper ----------
	function geo_call(method, args) {
		return new Promise((resolve, reject) => {
			frappe.call({
				method,
				args,
				async: true,
				callback: (r) => resolve(r.message || []),
				error: (e) => reject(e),
			});
		});
	}

	// ---------- Intercept frappe.ui.Dialog ----------
	// When the webshop opens an address dialog, we enhance it with geo fields.
	if (frappe.ui && frappe.ui.Dialog) {
		const OrigDialog = frappe.ui.Dialog;

		frappe.ui.Dialog = class GeoDialog extends OrigDialog {
			make() {
				super.make();

				// Check if this dialog has address fields
				const has_country = this.fields_dict && this.fields_dict.country;
				const has_state = this.fields_dict && this.fields_dict.state;

				if (has_country && has_state) {
					this._init_geo_address();
				}
			}

			_init_geo_address() {
				const dlg = this;
				_geo = { mode: "freeform", levels: [], map: {} };

				// Attach country change handler
				const country_field = dlg.fields_dict.country;
				if (country_field && country_field.$input) {
					country_field.$input.on("change", function () {
						const country = dlg.get_value("country");
						_handle_country_change(dlg, country);
					});
				}

				// If country is pre-filled, initialize
				setTimeout(() => {
					const country = dlg.get_value("country");
					if (country) {
						_setup_geo_for_dialog(dlg, country);
					}
				}, 500);
			}
		};
	}

	// ---------- Also hook into web forms ----------
	// For web form pages like /app/address/new or /addresses
	frappe.ready(function () {
		_try_enhance_web_form();
	});

	function _try_enhance_web_form() {
		// Look for address fields on the page (web forms)
		const $country = $('[data-fieldname="country"] input, select[data-fieldname="country"]');
		const $state = $('[data-fieldname="state"] input');

		if ($country.length && $state.length) {
			$country.on("change", function () {
				const country = $(this).val();
				_handle_web_form_country_change(country);
			});

			// If country is pre-filled
			setTimeout(() => {
				const country = $country.val();
				if (country) {
					_handle_web_form_country_change(country);
				}
			}, 1000);
		}
	}

	// ---------- Dialog handlers ----------
	async function _handle_country_change(dlg, country) {
		if (!country) {
			_reset_dialog_fields(dlg);
			_geo = { mode: "freeform", levels: [], map: {} };
			return;
		}

		let levels = [];
		try {
			levels = (await geo_call(GEO_API.get_levels, { country })) || [];
		} catch {
			_reset_dialog_fields(dlg);
			_geo = { mode: "freeform", levels: [], map: {} };
			return;
		}

		if (!levels.length) {
			_reset_dialog_fields(dlg);
			_geo = { mode: "freeform", levels: [], map: {} };
			return;
		}

		_geo = { mode: "guided", levels, map: {} };

		// Clear downstream values
		for (const f of LEVEL_FIELDS) {
			if (dlg.fields_dict[f]) {
				dlg.set_value(f, "");
			}
		}

		// Fetch first level options
		const first_field = levels[0].target_field;
		const options = await geo_call(GEO_API.get_options, {
			country,
			level_index: 1,
		});

		_set_dialog_autocomplete(dlg, first_field, options);

		// Attach cascading handlers for each level
		_attach_cascading_handlers(dlg, levels, country);
	}

	async function _setup_geo_for_dialog(dlg, country) {
		let levels = [];
		try {
			levels = (await geo_call(GEO_API.get_levels, { country })) || [];
		} catch {
			return;
		}

		if (!levels.length) return;

		_geo = { mode: "guided", levels, map: {} };

		// Build cascading chain for existing values
		let parent_code = null;
		for (let i = 0; i < levels.length; i++) {
			const lvl = levels[i];
			const fieldname = lvl.target_field;
			if (!dlg.fields_dict[fieldname]) continue;

			const args = { country, level_index: i + 1 };
			if (i > 0) {
				if (!parent_code) break;
				args.parent_code = parent_code;
			}

			const rows = await geo_call(GEO_API.get_options, args);
			_set_dialog_autocomplete(dlg, fieldname, rows);

			const current_val = dlg.get_value(fieldname);
			if (current_val) {
				const match = (rows || []).find((r) => r.label === current_val);
				parent_code = match ? match.value : null;
			} else {
				parent_code = null;
			}
		}

		_attach_cascading_handlers(dlg, levels, country);
	}

	function _attach_cascading_handlers(dlg, levels, country) {
		for (let i = 0; i < levels.length; i++) {
			const lvl = levels[i];
			const fieldname = lvl.target_field;
			const ctrl = dlg.fields_dict[fieldname];
			if (!ctrl || !ctrl.$input) continue;

			// Remove previous geo handlers
			ctrl.$input.off("change.geo_ext");

			ctrl.$input.on("change.geo_ext", async function () {
				const selected_label = dlg.get_value(fieldname);

				// Clear all downstream fields
				for (let j = i + 1; j < levels.length; j++) {
					const downstream = levels[j].target_field;
					if (dlg.fields_dict[downstream]) {
						dlg.set_value(downstream, "");
						_set_dialog_autocomplete(dlg, downstream, []);
					}
				}

				if (!selected_label) return;

				const next_lvl = levels[i + 1];
				if (!next_lvl) return;

				// Look up code from label
				const code =
					(_geo.map[fieldname] || {})[selected_label] ||
					selected_label;

				const rows = await geo_call(GEO_API.get_options, {
					country,
					level_index: i + 2,
					parent_code: code,
				});

				_set_dialog_autocomplete(dlg, next_lvl.target_field, rows);
			});
		}
	}

	function _set_dialog_autocomplete(dlg, fieldname, rows) {
		const ctrl = dlg.fields_dict[fieldname];
		if (!ctrl) return;

		const labels = (rows || []).map((r) => r.label);
		const map = {};
		for (const r of rows || []) map[r.label] = r.value;

		if (!_geo.map) _geo.map = {};
		_geo.map[fieldname] = map;

		// Set autocomplete data
		if (typeof ctrl.set_data === "function") {
			ctrl.set_data(labels);
		} else if (
			ctrl.$input &&
			ctrl.$input[0] &&
			ctrl.$input[0].awesomplete
		) {
			ctrl.$input[0].awesomplete.list = labels;
		} else if (ctrl.df) {
			// Change field to autocomplete-like behavior
			ctrl.df.options = labels.join("\n");
			if (ctrl.$input) {
				_setup_datalist(ctrl.$input, fieldname, labels);
			}
		}
	}

	function _reset_dialog_fields(dlg) {
		for (const f of LEVEL_FIELDS) {
			if (dlg.fields_dict[f]) {
				_set_dialog_autocomplete(dlg, f, []);
			}
		}
	}

	// ---------- Web Form handlers ----------
	async function _handle_web_form_country_change(country) {
		if (!country) {
			_reset_web_form_fields();
			return;
		}

		let levels = [];
		try {
			levels = (await geo_call(GEO_API.get_levels, { country })) || [];
		} catch {
			_reset_web_form_fields();
			return;
		}

		if (!levels.length) {
			_reset_web_form_fields();
			return;
		}

		_geo = { mode: "guided", levels, map: {} };

		// Clear downstream
		for (const f of LEVEL_FIELDS) {
			const $input = $(
				`[data-fieldname="${f}"] input, input[data-fieldname="${f}"]`
			);
			$input.val("");
		}

		// Fetch first level
		const first_field = levels[0].target_field;
		const options = await geo_call(GEO_API.get_options, {
			country,
			level_index: 1,
		});

		_set_web_form_autocomplete(first_field, options);

		// Attach cascading handlers
		for (let i = 0; i < levels.length; i++) {
			const fieldname = levels[i].target_field;
			const $input = $(
				`[data-fieldname="${fieldname}"] input, input[data-fieldname="${fieldname}"]`
			);

			$input.off("change.geo_ext");
			$input.on("change.geo_ext", async function () {
				const val = $(this).val();

				// Clear downstream
				for (let j = i + 1; j < levels.length; j++) {
					const downstream = levels[j].target_field;
					$(
						`[data-fieldname="${downstream}"] input, input[data-fieldname="${downstream}"]`
					).val("");
					_set_web_form_autocomplete(downstream, []);
				}

				if (!val) return;

				const next = levels[i + 1];
				if (!next) return;

				const code =
					(_geo.map[fieldname] || {})[val] || val;

				const rows = await geo_call(GEO_API.get_options, {
					country,
					level_index: i + 2,
					parent_code: code,
				});

				_set_web_form_autocomplete(next.target_field, rows);
			});
		}
	}

	function _set_web_form_autocomplete(fieldname, rows) {
		const labels = (rows || []).map((r) => r.label);
		const map = {};
		for (const r of rows || []) map[r.label] = r.value;

		if (!_geo.map) _geo.map = {};
		_geo.map[fieldname] = map;

		const $input = $(
			`[data-fieldname="${fieldname}"] input, input[data-fieldname="${fieldname}"]`
		);
		if ($input.length) {
			_setup_datalist($input, fieldname, labels);
		}
	}

	function _reset_web_form_fields() {
		for (const f of LEVEL_FIELDS) {
			_remove_datalist(f);
		}
	}

	// ---------- Datalist helper (HTML5 autocomplete) ----------
	function _setup_datalist($input, fieldname, options) {
		const listId = `geo-dl-${fieldname}`;
		_remove_datalist(fieldname);

		if (!options.length) {
			$input.removeAttr("list");
			return;
		}

		const $datalist = $(`<datalist id="${listId}"></datalist>`);
		for (const opt of options) {
			$datalist.append($(`<option value="${opt}"></option>`));
		}

		$("body").append($datalist);
		$input.attr("list", listId);
		$input.attr("autocomplete", "off");
	}

	function _remove_datalist(fieldname) {
		const listId = `geo-dl-${fieldname}`;
		$(`#${listId}`).remove();
	}
})();

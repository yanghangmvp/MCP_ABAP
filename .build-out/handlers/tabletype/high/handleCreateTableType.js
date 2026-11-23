"use strict";
/**
 * CreateTableType Handler — create an ABAP table type (TTYP).
 *
 * Table types had NO create tool at all: the Create* family covered
 * DOMA/DTEL/TABL/STRU/VIEW and friends, the compact `HandlerCreate` object_type
 * enum omitted TTYP, and `/sap/bc/adt/ddic/tabletypes` was only ever read (by
 * GetTypeInfo / GetWhereUsed). Consequence: any interface structure carrying
 * line items — a header with a nested item table — could not be built at all.
 *
 * The full flow here is: bare POST → lock → write the row type → unlock →
 * activate (verified). Two deliberate deviations from the dep:
 *
 *  - the row type is written by `writeTableTypeContent`, not the dep's
 *    `update()`: that one regex-patches tags which must already exist, and a
 *    freshly created table type has no rowType/accessType/primaryKey nodes, so
 *    the row type was silently dropped (identical to the domain create bug);
 *  - activation goes through `activateAndEvaluate`, so `activated` reflects
 *    SAP's verdict instead of echoing the request flag.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.TOOL_DEFINITION = void 0;
exports.handleCreateTableType = handleCreateTableType;
const adtMessages_1 = require("../../../lib/adtMessages");
const adtObjectOps_1 = require("../../../lib/adtObjectOps");
const clients_1 = require("../../../lib/clients");
const tableTypeXml_1 = require("../../../lib/tableTypeXml");
const utils_1 = require("../../../lib/utils");
const transportValidation_js_1 = require("../../../utils/transportValidation.js");
exports.TOOL_DEFINITION = {
    name: 'CreateTableType',
    available_in: ['onprem', 'cloud'],
    description: 'Operation: Create. Subject: Table type (TTYP). Create a new ABAP table type — an internal-table type over a row type — and activate it. Use this for nested line-item fields: create the item table type, then reference it from a structure field via table_ref (CreateStructure). The row type is normally a structure or data element (row_type_kind=dictionaryType, the default); pass built_in_data_type instead for a table of a predefined ABAP type.',
    inputSchema: {
        type: 'object',
        properties: {
            table_type_name: {
                type: 'string',
                description: 'Table type name (e.g., ZTT_ORDER_ITEM). Start with Z or Y, max 30 chars.',
            },
            package_name: {
                type: 'string',
                description: 'Package name (e.g., $TMP, ZMY_PKG).',
            },
            row_type_name: {
                type: 'string',
                description: 'Row type: the DDIC object each table line has — a structure, table or data element (e.g., ZS_ORDER_ITEM). Required unless built_in_data_type is given.',
            },
            row_type_kind: {
                type: 'string',
                enum: [...tableTypeXml_1.TABLE_TYPE_ROW_KINDS],
                description: "How the row type is specified. Default 'dictionaryType' (a structure/table/data element). Use 'predefinedAbapType' together with built_in_data_type for a table of a built-in type (e.g., a table of STRING).",
            },
            built_in_data_type: {
                type: 'string',
                description: "Built-in ABAP type for the row (e.g., STRING, CHAR, INT4) when row_type_kind is 'predefinedAbapType' / 'refToPredefinedAbapType'. Mutually exclusive with row_type_name.",
            },
            built_in_length: {
                type: 'number',
                description: 'Length for built_in_data_type (default 0).',
            },
            built_in_decimals: {
                type: 'number',
                description: 'Decimals for built_in_data_type (default 0).',
            },
            access_type: {
                type: 'string',
                enum: [...tableTypeXml_1.TABLE_TYPE_ACCESS_TYPES],
                description: "Table kind: 'standard' (default), 'sorted', 'hashed', 'index' or 'notSpecified'.",
            },
            primary_key_definition: {
                type: 'string',
                enum: [...tableTypeXml_1.TABLE_TYPE_KEY_DEFINITIONS],
                description: "Primary key definition: 'standard' (default), 'rowType', 'keyComponents' or 'notSpecified'.",
            },
            primary_key_kind: {
                type: 'string',
                enum: [...tableTypeXml_1.TABLE_TYPE_KEY_KINDS],
                description: "Primary key kind: 'nonUnique' (default), 'unique' or 'notSpecified'. A hashed table requires 'unique'.",
            },
            description: {
                type: 'string',
                description: 'Description (defaults to table_type_name). Max 60 chars.',
            },
            transport_request: {
                type: 'string',
                description: 'Transport request. Required for transportable packages; leave empty for $TMP.',
            },
            activate: {
                type: 'boolean',
                description: "Activate after creation. Default: true. The reported activated flag is SAP's own verdict, not a copy of this parameter.",
            },
        },
        required: ['table_type_name', 'package_name'],
    },
};
async function handleCreateTableType(context, args) {
    const { connection, logger } = context;
    const name = (args?.table_type_name || '').toUpperCase();
    try {
        if (!args?.table_type_name) {
            return (0, utils_1.return_error)(new Error('table_type_name is required'));
        }
        if (!args?.package_name) {
            return (0, utils_1.return_error)(new Error('package_name is required'));
        }
        if (!args.row_type_name && !args.built_in_data_type) {
            return (0, utils_1.return_error)(new utils_1.McpError(utils_1.ErrorCode.InvalidParams, 'Either row_type_name (a structure/table/data element) or built_in_data_type ' +
                '(for a table of a predefined ABAP type) must be given — a table type without a ' +
                'row type cannot be activated.'));
        }
        // SAP does not reject an over-long name, it TRUNCATES it, which then
        // surfaces as a misleading "already exists" on the truncated name.
        (0, utils_1.assertNameLength)('table_type', name, 'Table type');
        try {
            (0, transportValidation_js_1.validateTransportRequest)(args.package_name, args.transport_request);
        }
        catch (e) {
            return (0, utils_1.return_error)(e);
        }
        (0, clients_1.createAdtClient)(connection, logger); // wrap connection (sap-language pinning)
        const { responsible, masterSystem, masterLanguage } = (0, utils_1.getSystemContext)();
        const lang = (masterLanguage ||
            process.env.SAP_LANGUAGE ||
            'EN').toUpperCase();
        const transport = args.transport_request?.trim() || undefined;
        const uri = (0, tableTypeXml_1.tableTypeUri)(name);
        const rowKind = args.row_type_kind ??
            (args.built_in_data_type ? 'predefinedAbapType' : 'dictionaryType');
        const createBody = (0, tableTypeXml_1.buildTableTypeCreateXml)({
            name,
            packageName: args.package_name,
            description: args.description,
            masterLanguage: lang,
            masterSystem,
            responsible,
        });
        const createParams = { 'sap-language': lang };
        if (transport)
            createParams.corrNr = transport;
        // Force stateless for the POST. Both mechanisms are needed:
        //   * setSessionMode omits the stateful header, but it does NOT terminate a
        //     server session an earlier stateful op (lock/activate) left alive on
        //     this shared connection — so the create still lands in that session and
        //     the new object is born holding an implicit EDIT LOCK, which then makes
        //     every later lock fail 403 "<user> is currently editing <object>".
        //   * withExplicitStatelessHeader SENDS `x-sap-adt-sessiontype: stateless`,
        //     which does terminate it.
        // Proven by an A/B probe on DM2: with setSessionMode alone a freshly created
        // message class was already locked; with the explicit header it was not.
        // Same remedy as the P4 GetPackageContents nodestructure-bleed fix.
        (0, adtObjectOps_1.setSessionMode)(connection, 'stateless');
        const restoreStateless = (0, utils_1.withExplicitStatelessHeader)(connection);
        try {
            await (0, utils_1.makeAdtRequestWithTimeout)(connection, '/sap/bc/adt/ddic/tabletypes', 'POST', 'default', createBody, createParams, {
                // BOTH headers are required: the collection answers 406
                // ExceptionResourceNotAcceptable when Accept is absent (verified live).
                'Content-Type': tableTypeXml_1.CT_TABLE_TYPE,
                Accept: tableTypeXml_1.CT_TABLE_TYPE,
            });
        }
        finally {
            restoreStateless();
        }
        logger?.info(`Table type created (bare): ${name}`);
        // Write the row type under a lock. Serialized through runExclusive because
        // setSessionType is connection-global and the server dispatches tool calls
        // concurrently on one shared connection.
        await (0, adtObjectOps_1.runExclusive)(connection, async () => {
            (0, adtObjectOps_1.setSessionMode)(connection, 'stateful');
            let lockHandle;
            try {
                lockHandle = await (0, adtObjectOps_1.lockAdt)(connection, uri);
                await (0, tableTypeXml_1.writeTableTypeContent)(connection, name, {
                    // ALWAYS send a description: SAP does not persist the one from the
                    // bare create (the GET of a fresh table type carries no
                    // adtcore:description at all), and the PUT then fails 400
                    // "missing description". Verified live.
                    description: args.description || name,
                    row_type_name: args.row_type_name,
                    row_type_kind: rowKind,
                    built_in_type: args.built_in_data_type
                        ? {
                            data_type: args.built_in_data_type,
                            length: args.built_in_length,
                            decimals: args.built_in_decimals,
                        }
                        : undefined,
                    access_type: args.access_type ?? 'standard',
                    primary_key_definition: args.primary_key_definition ?? 'standard',
                    primary_key_kind: args.primary_key_kind ?? 'nonUnique',
                }, lockHandle, transport);
            }
            finally {
                if (lockHandle) {
                    try {
                        await (0, adtObjectOps_1.unlockAdt)(connection, uri, lockHandle);
                    }
                    catch (unlockError) {
                        logger?.warn(`Failed to unlock table type ${name}: ${unlockError?.message || unlockError}`);
                    }
                }
                (0, adtObjectOps_1.setSessionMode)(connection, 'stateless');
            }
        });
        logger?.info(`Table type row type written: ${name}`);
        const shouldActivate = args.activate !== false;
        const activation = shouldActivate
            ? await (0, adtObjectOps_1.activateAndEvaluate)(connection, [{ name, type: 'TTYP/DA' }])
            : undefined;
        if (activation && !activation.success) {
            // Report the failure, but say plainly that the object DOES exist — the
            // caller has to either fix the row type or delete the table type.
            return (0, utils_1.return_error)(new Error(`Table type ${name} was created but ACTIVATION FAILED: ` +
                `${(0, adtMessages_1.formatAdtMessages)(activation.errors)}. The table type exists in an inactive ` +
                `state — fix the row type (${args.row_type_name || args.built_in_data_type}) ` +
                `and re-run, or remove it with DeleteTableType.`));
        }
        return (0, utils_1.return_response)({
            data: JSON.stringify({
                success: true,
                table_type_name: name,
                package_name: args.package_name,
                transport_request: transport || null,
                row_type_name: args.row_type_name || null,
                row_type_kind: rowKind,
                built_in_data_type: args.built_in_data_type || null,
                access_type: args.access_type ?? 'standard',
                primary_key_definition: args.primary_key_definition ?? 'standard',
                primary_key_kind: args.primary_key_kind ?? 'nonUnique',
                type: 'TTYP/DA',
                // SAP's verdict, not the request flag.
                activated: activation ? activation.activated : false,
                activation_warnings: activation?.warnings.length
                    ? activation.warnings
                    : undefined,
                uri,
                message: shouldActivate
                    ? `Table type ${name} created and activated successfully`
                    : `Table type ${name} created successfully (not activated)`,
            }, null, 2),
            status: 200,
            statusText: 'OK',
            headers: {},
            config: {},
        });
    }
    catch (error) {
        if (error instanceof utils_1.McpError)
            return (0, utils_1.return_error)(error);
        const status = error?.response?.status;
        const body = error?.response?.data;
        const bodyText = body
            ? typeof body === 'string'
                ? body
                : JSON.stringify(body)
            : '';
        const msg = [
            `Error creating table type ${name}`,
            status ? `HTTP ${status}` : '',
            error instanceof Error ? error.message : String(error),
            bodyText ? `ADT response: ${bodyText.slice(0, 1200)}` : '',
        ]
            .filter(Boolean)
            .join(' | ');
        logger?.error(msg);
        return (0, utils_1.return_error)(new Error(msg));
    }
}
//# sourceMappingURL=handleCreateTableType.js.map
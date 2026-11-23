"use strict";
/**
 * GetFunctionModule Handler - Read ABAP FunctionModule via AdtClient
 *
 * Uses AdtClient.getFunctionModule().read() for high-level read operation.
 * Supports both active and inactive versions.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.TOOL_DEFINITION = void 0;
exports.handleGetFunctionModule = handleGetFunctionModule;
const clients_1 = require("../../../lib/clients");
const utils_1 = require("../../../lib/utils");
const parseContainerGroup_1 = require("../shared/parseContainerGroup");
exports.TOOL_DEFINITION = {
    name: 'GetFunctionModule',
    available_in: ['onprem', 'cloud', 'legacy'],
    description: 'Retrieve an ABAP function module definition. Supports reading the active or ' +
        'inactive version. NOTE: the containing function GROUP is REQUIRED — ADT addresses ' +
        'a function module as <group>/fmodules/<module>, so there is no lookup by module ' +
        'name alone. If you only know the module name, resolve the group from TFDIR: run ' +
        'GetSqlQuery on table TFDIR filtered by FUNCNAME, take PNAME and drop its leading ' +
        'SAPL prefix.',
    inputSchema: {
        type: 'object',
        properties: {
            function_module_name: {
                type: 'string',
                description: 'FunctionModule name (e.g., Z_MY_FUNCTIONMODULE).',
            },
            function_group_name: {
                type: 'string',
                description: 'REQUIRED. Function group containing the module (e.g., Z_MY_FUNCTIONGROUP). Not optional: ADT has no lookup-by-module-name-alone. To resolve it from the module name, read TFDIR-PNAME (GetSqlQuery) and drop the SAPL prefix.',
            },
            version: {
                type: 'string',
                enum: ['active', 'inactive'],
                description: 'Version to read: "active" (default) for deployed version, "inactive" for modified but not activated version.',
                default: 'active',
            },
        },
        required: ['function_module_name', 'function_group_name'],
    },
};
/**
 * Main handler for GetFunctionModule MCP tool
 *
 * Uses AdtClient.getFunctionModule().read() - high-level read operation
 */
async function handleGetFunctionModule(context, args) {
    const { connection, logger } = context;
    try {
        const { function_module_name, function_group_name, version = 'active', } = args;
        // Validation
        if (!function_module_name || !function_group_name) {
            return (0, utils_1.return_error)(new Error('function_module_name and function_group_name are required'));
        }
        const client = (0, clients_1.createAdtClient)(connection, logger);
        const functionModuleName = function_module_name.toUpperCase();
        const functionGroupName = function_group_name.toUpperCase();
        logger?.info(`Reading function module ${functionModuleName} in ${functionGroupName}, version: ${version}`);
        try {
            const functionModuleObject = client.getFunctionModule();
            // Verify ownership first — ADT resolves FM by name regardless of group
            // segment in URL, so we reject mismatches before returning source.
            const metaResult = await functionModuleObject.readMetadata({
                functionModuleName,
                functionGroupName,
            });
            const metadataXml = typeof metaResult?.metadataResult?.data === 'string'
                ? metaResult.metadataResult.data
                : null;
            const realGroup = (0, parseContainerGroup_1.assertFunctionGroupMatches)(metadataXml, functionGroupName, functionModuleName);
            const readResult = await functionModuleObject.read({ functionModuleName, functionGroupName: realGroup }, version);
            if (!readResult || !readResult.readResult) {
                throw new Error(`FunctionModule ${functionModuleName} not found`);
            }
            // Extract data from read result
            let functionModuleData;
            if (typeof readResult.readResult.data === 'string') {
                functionModuleData = readResult.readResult.data;
            }
            else {
                try {
                    functionModuleData = JSON.stringify(readResult.readResult.data);
                }
                catch {
                    // Fallback for circular references (e.g. raw Axios response objects)
                    functionModuleData = String(readResult.readResult.data);
                }
            }
            logger?.info(`GetFunctionModule completed successfully: ${functionModuleName} in ${realGroup}`);
            return (0, utils_1.return_response)({
                data: JSON.stringify({
                    success: true,
                    function_module_name: functionModuleName,
                    function_group_name: realGroup,
                    version,
                    function_module_data: functionModuleData,
                    status: readResult.readResult.status,
                    status_text: readResult.readResult.statusText,
                }, null, 2),
            });
        }
        catch (error) {
            logger?.error(`Error reading function module ${functionModuleName}: ${error?.message || error}`);
            // Parse error message
            let errorMessage = `Failed to read function module: ${error.message || String(error)}`;
            if (error.response?.status === 404) {
                errorMessage = `FunctionModule ${functionModuleName} not found.`;
            }
            else if (error.response?.status === 423) {
                errorMessage = `FunctionModule ${functionModuleName} is locked by another user.`;
            }
            return (0, utils_1.return_error)(new Error(errorMessage));
        }
    }
    catch (error) {
        return (0, utils_1.return_error)(error);
    }
}
//# sourceMappingURL=handleGetFunctionModule.js.map
/**
 * UpdateMessageClass Handler - Set the messages of an ABAP message class (MSAG).
 *
 * REPLACE semantics: the provided `messages` array becomes the complete message
 * set. (GET first with GetMessageClass, modify, then send the full list.)
 * Workflow: GET current (preserve root attrs + package) -> lock -> PUT full XML
 * -> unlock. Message classes are active on save (no separate activation).
 */
import type { HandlerContext } from '../../../lib/handlers/interfaces';
export declare const TOOL_DEFINITION: {
    readonly name: "UpdateMessageClass";
    readonly available_in: readonly ["onprem", "cloud", "legacy"];
    readonly description: "Operation: Update. Subject: MessageClass. Replace the messages of an existing ABAP message class. The provided messages array becomes the complete set (read first, modify, resend).";
    readonly inputSchema: {
        readonly type: "object";
        readonly properties: {
            readonly message_class_name: {
                readonly type: "string";
                readonly description: "Message class name (must exist).";
            };
            readonly messages: {
                readonly type: "array";
                readonly description: "Complete list of messages for this class.";
                readonly items: {
                    readonly type: "object";
                    readonly properties: {
                        readonly msgno: {
                            readonly type: "string";
                            readonly description: "Message number 000-999 (padded to 3 digits).";
                        };
                        readonly text: {
                            readonly type: "string";
                            readonly description: "Short text (may contain &1..&9 placeholders).";
                        };
                        readonly self_explanatory: {
                            readonly type: "boolean";
                            readonly description: "Message is self-explanatory (no long text). Default: true.";
                        };
                    };
                    readonly required: readonly ["msgno", "text"];
                };
            };
            readonly transport_request: {
                readonly type: "string";
                readonly description: "Transport request (if transportable).";
            };
        };
        readonly required: readonly ["message_class_name", "messages"];
    };
};
interface MsgInput {
    msgno: string | number;
    text: string;
    self_explanatory?: boolean;
}
interface UpdateMessageClassArgs {
    message_class_name: string;
    messages: MsgInput[];
    transport_request?: string;
}
export declare function handleUpdateMessageClass(context: HandlerContext, args: UpdateMessageClassArgs): Promise<{
    isError: boolean;
    content: {
        type: string;
        text: any;
    }[];
}>;
export {};
//# sourceMappingURL=handleUpdateMessageClass.d.ts.map
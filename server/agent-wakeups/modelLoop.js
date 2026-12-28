import {
  callModel, createModelAccessContext, resolveChatModelConfig, workspaceUsageSink,
} from '../aiGateway/index.js';
import { executeTool, filterToolsForAgent } from '../tools.js';
import { offeredToolNames, runWithOfferedTools, toolNotOfferedResult } from '../tools/rbac/offeredTools.js';
import { resolveWakeMaxRounds, runWakeLoop } from './wakeLoop.js';

export async function runWakeModel({ agent, systemPrompt, userPrompt, wakeId, messageId, workspaceId, userId }) {
  const accessContext = createModelAccessContext({ userId, workspaceId, source: 'agent-wakeup' });
  const config = resolveChatModelConfig({
    modelProvider: agent.model_provider,
    modelName: agent.model_name,
  });
  const tools = await filterToolsForAgent(agent.id, { workspaceId, userId });
  // Only the tools offered here run (server/tools/rbac/offeredTools.js).
  const offered = offeredToolNames(tools);
  return runWithOfferedTools(tools, async () => wakeOffered({
    agent, tools, offered, accessContext, config, systemPrompt, userPrompt, wakeId, messageId, workspaceId, userId,
  }));
}

async function wakeOffered({
  agent, tools, offered, accessContext, config, systemPrompt, userPrompt, wakeId, messageId, workspaceId, userId,
}) {
  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];

  const ask = async ({ round, final }) => {
    // The last turn after the round limit keeps the tool list (the history holds tool calls)
    // but asks the model not to use any, so it writes a summary instead.
    const body = { model: config.model, max_tokens: 4096, messages, tools };
    if (final) body.tool_choice = 'none';
    const data = await callModel({
      accessContext,
      config,
      body,
      logContext: { source: 'agent-wakeup', agentId: agent.id, wakeId, round, final },
      usageAttribution: {
        workspaceId,
        actor: { kind: 'user', id: userId },
        source: 'agent-wakeup',
        agentId: agent.id,
        wakeId,
      },
      usageSink: workspaceUsageSink,
    });
    return data.choices?.[0]?.message;
  };

  const runTool = (name, args) => (offered.has(name)
    ? executeTool(agent.id, name, args, {
      agentWakeId: wakeId,
      sourceMessageId: messageId,
      workspaceId,
      userId,
    })
    : toolNotOfferedResult(name));

  return runWakeLoop({
    messages,
    tools,
    maxRounds: resolveWakeMaxRounds(process.env.WAKE_MAX_ROUNDS),
    ask,
    runTool,
  });
}

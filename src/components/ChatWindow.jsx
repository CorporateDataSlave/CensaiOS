/* eslint-disable no-unused-vars -- JSX references are not detected by the legacy lint config. */
import React from 'react';
import { WindowTitle } from './Windows.jsx';
import { Icon } from './Icons.jsx';
import { useChat } from './chat/useChat.js';
import { ChatBubble } from './chat/ChatBubble.jsx';
import { ChatInput } from './chat/ChatInput.jsx';
import { ChatEmptyState } from './chat/ChatEmptyState.jsx';
import { ModelChip } from './chat/ModelChip.jsx';
import { AutoPickNote } from './chat/AutoPickNote.jsx';
import { FreeAiAllowanceNotice } from './chat/FreeAiAllowanceNotice.jsx';
import { GrokSourceBar } from './chat/GrokSourceBar.jsx';
import { useGrokSource } from './chat/useGrokSource.js';
import { RelatedContext } from './doc/RelatedContext.jsx';
import { useWorkspaceStore } from '../lib/store.js';
import { agentHueStyle } from '../lib/chat/persona.js';
import { AgentEndpointPanel } from './agentEndpoints/AgentEndpointPanel.jsx';
import { OutsideToolsPanel } from './outsideTools/OutsideToolsPanel.jsx';
import { AgentMemoryPanel } from './agentMemory/AgentMemoryPanel.jsx';
import { AgentScoutPanel } from './agentScout/AgentScoutPanel.jsx';
import { hostedVendorOf } from './agent/HostedBadge.jsx';
import { CENSAI_ID } from '../lib/censai/handoffs.js';
import { planResultMessage } from '../lib/censai/plans.js';
import { getAgents } from '../lib/agentStore.js';
import { usePlanWatch } from './censai/usePlanWatch.js';
import { placeLines, useBoardPlanLines } from './censai/useBoardPlanLines.js';
import { CensaiPlanCards } from './censai/CensaiPlanCards.jsx';
import { AgentInfoCard } from './chat/AgentInfoCard.jsx';
import { useScrollFade } from './chat/useScrollFade.js';
import './chat/blurredChat.css';

export function ChatWindow({ win, onUpdate, allWins, canvasGroups, currentProject, isActive, workspaceId }) {
  const activeWorkspaceId = useWorkspaceStore(state => state.workspaceId);
  const sendVia = React.useRef(null);
  const chat = useChat({ win, onUpdate, allWins, canvasGroups, currentProject, isActive, sendVia });
  const { agent, msgs, sending, capabilities, speaker } = chat;
  const visible = msgs.filter(m => !m.hidden);
  const lastAgentIndex = msgs.reduce((last, m, i) => (m.from !== 'me' && !m.hidden ? i : last), -1);
  const provider = agent.model_provider || agent.modelProvider || null;
  // A hosted agent answers from its vendor, so no model is picked here.
  const hosted = hostedVendorOf(agent);
  // Grok: run on the person's own Grok sign-in or on their xAI key.
  const grok = useGrokSource({ win, onUpdate, provider });
  sendVia.current = grok.sendVia;
  // One panel over the chat at a time: 'info' (the Agent info card), 'memory',
  // 'scout', 'tools' (outside tools) or 'share' (Share agent).
  const [panel, setPanel] = React.useState(null);
  const infoOpen = panel === 'info';
  const sharing = panel === 'share';
  const toolsOpen = panel === 'tools';
  const memoryOpen = panel === 'memory';
  const scoutOpen = panel === 'scout';
  // Picking a model by hand overrides Auto-pick, so it turns off.
  const selectModel = (p, model) => {
    if (chat.autoPick.on) chat.autoPick.setAuto(false);
    chat.selectModel(p, model);
  };
  const togglePanel = (name) => setPanel((open) => (open === name ? null : name));
  // A click on the (i) itself first closes the card as a click outside it;
  // the click that follows must not open it straight back up.
  const infoClosedAt = React.useRef(0);
  const closeInfo = React.useCallback((why) => {
    if (why === 'outside') infoClosedAt.current = Date.now();
    setPanel((open) => (open === 'info' ? null : open));
  }, []);
  const toggleInfo = () => {
    if (!infoOpen && Date.now() - infoClosedAt.current < 400) return;
    togglePanel('info');
  };
  // Older messages fade out as they scroll up toward the header.
  useScrollFade(chat.scrollRef);
  const boardId = workspaceId ?? activeWorkspaceId;
  // Censai's chat on the board follows the plans Censai hands out, live, the
  // same way the pinned chat in the corner does (one shared watch for both),
  // and gets each plan's checked result line. Plans are the person's own, and
  // this chat may be shared with the board, so those lines stay in this browser.
  const isCensai = agent.id === CENSAI_ID && !win.demoMode;
  const planLines = useBoardPlanLines(isCensai ? `${win.id}:${win.chatId || ''}` : null);
  const watch = usePlanWatch({
    workspaceId: boardId,
    enabled: isCensai,
    onResult: (plan) => planLines.add({ ...planResultMessage(plan), at: new Date().toISOString() }),
  });
  const linesAfter = React.useMemo(() => placeLines(msgs, planLines.lines), [msgs, planLines.lines]);
  const planLine = (line, i) => <ChatBubble key={`plan-line-${line.ts}-${i}`} message={line} index={-1} agent={agent} />;
  // A reply from Censai may have handed out a plan: look right away.
  const refreshPlans = watch.refresh;
  const wasSending = React.useRef(sending);
  React.useEffect(() => {
    if (wasSending.current && !sending && isCensai) refreshPlans();
    wasSending.current = sending;
  }, [sending, isCensai, refreshPlans]);
  // A new plan card comes into view under the reply that started it.
  const planCount = watch.plans.length;
  React.useLayoutEffect(() => {
    const el = chat.scrollRef.current;
    if (el && planCount > 0) el.scrollTop = el.scrollHeight;
  }, [planCount, chat.scrollRef]);
  const family = React.useMemo(() => (isCensai ? getAgents() : []), [isCensai]);
  const showPlans = isCensai && (watch.plans.length > 0 || planLines.lines.length > 0 || Boolean(watch.stopError) || Boolean(watch.pollError));
  const canShare = Boolean(win.agentId && boardId && !win.demoMode);
  // Memory, Scout, Tools and Share live in the Agent info card, not in the
  // header (the owner's sketch): the header keeps the (i) and New chat.
  const infoRows = canShare ? [
    { id: 'memory', label: 'Memory', hint: `What ${agent.name} remembers for you`, icon: <Icon.Memory size={14} />, onSelect: () => setPanel('memory') },
    { id: 'scout', label: 'Scout', hint: 'Maps the code and points to the line to change', icon: <Icon.Eye size={14} />, onSelect: () => setPanel('scout') },
    { id: 'tools', label: 'Tools', hint: 'Tools from outside MCP servers', icon: <Icon.Toolbox size={14} />, onSelect: () => setPanel('tools') },
    { id: 'share', label: 'Share', hint: `Let other apps ask ${agent.name}`, icon: <Icon.Plug size={14} />, onSelect: () => setPanel('share') },
  ] : [];
  const infoLine = hosted ? `Hosted on ${hosted.label}` : [capabilities?.model, agent.role].filter(Boolean).join(' · ');
  const actions = [
    { id: 'agent-info', label: '', title: `About ${agent.name}`, icon: <Icon.Info size={14} />, pressed: infoOpen || memoryOpen || scoutOpen || toolsOpen || sharing, onSelect: toggleInfo },
    msgs.length > 0 ? { id: 'new-chat', label: 'New chat', icon: <Icon.Plus size={13} />, onSelect: () => onUpdate({ msgs: [], chatId: `chat:${win.id}:${Date.now()}` }) } : null,
  ].filter(Boolean);

  return (
    <>
      <WindowTitle
        agent={agent}
        label={agent.name}
        subtitle={hosted ? `Hosted on ${hosted.label}` : capabilities?.model || agent.role}
        attachedAgentIds={win.attachedAgents}
        onDetach={(id) => onUpdate({ attachedAgents: (win.attachedAgents || []).filter(a => a !== id) })}
        actions={actions.length ? actions : undefined}
      />
      <div className="hb-chat" data-chat-root data-agent-hue="" data-chat-style={win.chatStyle === 'blurred' ? 'blurred' : undefined} style={agentHueStyle(agent)}>
        {infoOpen && (
          <AgentInfoCard agent={agent} line={infoLine} rows={infoRows} onClose={closeInfo} />
        )}
        {sharing && canShare && (
          <AgentEndpointPanel agent={{ ...agent, id: win.agentId }} windowId={win.id} workspaceId={boardId} onClose={() => setPanel(null)} />
        )}
        {memoryOpen && canShare && (
          <AgentMemoryPanel agent={{ ...agent, id: win.agentId }} onClose={() => setPanel(null)} />
        )}
        {scoutOpen && canShare && (
          <AgentScoutPanel agent={{ ...agent, id: win.agentId }} workspaceId={boardId} onClose={() => setPanel(null)} />
        )}
        {toolsOpen && canShare && (
          <OutsideToolsPanel agent={{ ...agent, id: win.agentId }} onClose={() => setPanel(null)} />
        )}
        <div ref={chat.scrollRef} className="hb-chat-scroll">
          {visible.length === 0 && !sending && !showPlans ? (
            <ChatEmptyState agent={agent} model={capabilities?.model} onPick={(prompt) => chat.send(null, prompt)} />
          ) : (
            <div className="hb-chat-col">
              {(linesAfter.get(-1) || []).map(planLine)}
              {msgs.map((m, i) => (
                <React.Fragment key={i}>
                <ChatBubble
                  message={m}
                  index={i}
                  agent={m.from === 'me' ? null : agent}
                  isLast={i === lastAgentIndex && !sending}
                  copied={chat.copiedMessage === i}
                  onCopy={chat.copyMessage}
                  onRetry={sending ? undefined : chat.retry}
                  onBranch={chat.branch}
                  onSend={chat.sendArtifact}
                  onSpeak={capabilities.voiceOutput ? (message, index) => speaker.speak(index, message.text) : undefined}
                  speaking={speaker.playingKey === i}
                  speakLoading={speaker.loadingKey === i}
                />
                {(linesAfter.get(i) || []).map(planLine)}
                </React.Fragment>
              ))}
              {sending && (
                <ChatBubble
                  message={{ from: agent.id, text: chat.streamText }}
                  index={msgs.length}
                  agent={agent}
                  live={{ liveStatus: chat.liveStatus, activityLog: chat.activityLog }}
                />
              )}
              {isCensai && <CensaiPlanCards watch={watch} agents={family} />}
              <RelatedContext workspaceId={workspaceId} query={msgs[msgs.length - 1]?.content || ''} />
            </div>
          )}
        </div>
        <FreeAiAllowanceNotice
          workspaceId={workspaceId ?? activeWorkspaceId}
          skip={Boolean(hosted) || grok.active || provider === 'ollama'}
          refreshKey={msgs.filter(message => message.from === 'agent').length}
        />
        <AutoPickNote pick={chat.autoPick.pick} onTurnOff={() => chat.autoPick.setAuto(false)} />
        <GrokSourceBar grok={grok} />
        <ChatInput
          draft={chat.draft}
          setDraft={chat.setDraft}
          sending={sending}
          send={chat.send}
          onStop={chat.stop}
          imageAttachment={chat.imageAttachment}
          onUpdate={onUpdate}
          capabilities={capabilities}
          attachments={chat.attachments}
          attachError={chat.attachError || chat.modelStatus}
          clearAttachError={chat.attachError ? chat.clearAttachError : undefined}
          addFiles={chat.addFiles}
          removeAttachment={chat.removeAttachment}
          recorder={chat.recorder}
          autoSpeak={chat.autoSpeak}
          setAutoSpeak={chat.setAutoSpeak}
          speakerError={speaker.error}
          placeholder={`Message ${agent.name}`}
          modelChip={hosted ? null : <ModelChip capabilities={capabilities} provider={provider} onSelect={win.demoMode ? undefined : selectModel} status={chat.modelStatus}
            auto={win.demoMode ? undefined : { on: chat.autoPick.on, toggle: chat.autoPick.setAuto }} />}
        />
      </div>
    </>
  );
}

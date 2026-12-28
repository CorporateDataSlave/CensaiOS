/* eslint-disable no-unused-vars -- JSX references are not detected by the legacy lint config. */
import React from 'react';
import { StepDots } from './StepDots.jsx';

/**
 * The live part of a reply while the agent works (spec 3): one dot per step,
 * the step under way in green, and a quiet line saying what it is doing.
 * Nothing flashes or spins; the details of each step open from the finished
 * reply (StepDots).
 */
export function ChatStatus({ liveStatus, activityLog = [], streaming = false }) {
  const running = liveStatus?.status === 'calling_tool' && liveStatus.detail ? liveStatus.detail : null;
  return <StepDots tools={activityLog} running={running} live streaming={streaming} />;
}

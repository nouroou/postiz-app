'use client';

import { Tooltip } from 'react-tooltip';
export const ToolTip = () => {
  return (
    <Tooltip
      id="tooltip"
      className="z-[200] max-w-[min(24rem,calc(100vw-2rem))] whitespace-normal [overflow-wrap:anywhere]"
    />
  );
};

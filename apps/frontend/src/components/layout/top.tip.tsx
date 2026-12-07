'use client';

import { Tooltip } from 'react-tooltip';
export const ToolTip = () => {
  return (
    <Tooltip
      className="z-[200] max-w-[calc(100vw-2rem)] whitespace-pre-line [overflow-wrap:anywhere]"
      id="tooltip"
    />
  );
};

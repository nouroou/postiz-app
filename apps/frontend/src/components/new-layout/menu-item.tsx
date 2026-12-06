'use client';
import { FC, ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import clsx from 'clsx';
import Link from 'next/link';

export const MenuItem: FC<{
  label: string;
  icon: ReactNode;
  path: string;
  onClick?: () => void;
  compact?: boolean;
  onNavigate?: () => void;
}> = ({
  label,
  icon,
  path,
  onClick,
  compact,
  onNavigate,
}) => {
  const currentPath = usePathname();
  const isActive = currentPath.indexOf(path) === 0;

  const className = clsx(
    'group flex w-full items-center rounded-[12px] font-[600] hover:bg-boxFocused hover:text-textItemFocused transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-newTextColor/70',
    compact
      ? 'min-h-11 gap-3 px-3 py-2'
      : 'minCustom:h-[54px] custom:h-[44px] py-[8px] px-[6px] minCustom:gap-[4px] custom:gap-[2px] flex-col justify-center',
    isActive ? 'text-textItemFocused bg-boxFocused' : 'text-textItemBlur'
  );

  const inner = (
    <>
      <div className={compact ? 'flex w-6 shrink-0 justify-center' : 'custom:scale-90 transition-transform'}>{icon}</div>
      <div className={compact ? 'text-sm' : 'custom:text-[9px] minCustom:text-[10px] leading-[1.1] text-center'}>
        {label}
      </div>
    </>
  );

  if (onClick) {
    return (
      <button type="button" onClick={() => {
        onNavigate?.();
        onClick();
      }} title={label} className={className}>
        {inner}
      </button>
    );
  }

  return (
    <Link
      prefetch={true}
      href={path}
      onClick={onNavigate}
      aria-current={isActive ? 'page' : undefined}
      title={label}
      {...path.indexOf('http') === 0 && { target: '_blank' }}
      className={className}
    >
      {inner}
    </Link>
  );
};

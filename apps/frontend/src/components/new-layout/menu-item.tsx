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
    'group flex w-full items-center rounded-xl font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-newTextColor/70 motion-reduce:transition-none',
    compact
      ? clsx(
          'min-h-12 gap-3 px-2 py-1.5 text-start',
          isActive
            ? 'bg-btnPrimary text-white'
            : 'text-newTextColor hover:bg-boxHover active:bg-btnSimple'
        )
      : clsx(
          'minCustom:h-[54px] custom:h-[44px] py-[8px] px-[6px] minCustom:gap-[4px] custom:gap-[2px] flex-col justify-center hover:bg-boxFocused hover:text-textItemFocused',
          isActive ? 'bg-boxFocused text-textItemFocused' : 'text-textItemBlur'
        )
  );

  const inner = (
    <>
      <span
        aria-hidden="true"
        className={compact
          ? clsx('flex size-9 shrink-0 items-center justify-center rounded-lg', isActive ? 'bg-white/15' : 'text-newTextColor/65')
          : 'custom:scale-90 transition-transform'}
      >
        {icon}
      </span>
      <span className={compact ? 'min-w-0 break-words text-sm' : 'custom:text-[9px] minCustom:text-[10px] leading-[1.1] text-center'}>
        {label}
      </span>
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

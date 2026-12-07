'use client';

import React, { ReactNode, useCallback, useState } from 'react';
import { Drawer } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { Logo } from '@gitroom/frontend/components/new-layout/logo';
import { Plus_Jakarta_Sans } from 'next/font/google';
const ModeComponent = dynamic(
  () => import('@gitroom/frontend/components/layout/mode.component'),
  {
    ssr: false,
  }
);

import clsx from 'clsx';
import dynamic from 'next/dynamic';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { useSearchParams } from 'next/navigation';
import useSWR from 'swr';
import { CheckPayment } from '@gitroom/frontend/components/layout/check.payment';
import { ToolTip } from '@gitroom/frontend/components/layout/top.tip';
import { ShowMediaBoxModal } from '@gitroom/frontend/components/media/media.component';
import { ShowLinkedinCompany } from '@gitroom/frontend/components/launches/helpers/linkedin.component';
import { MediaSettingsLayout } from '@gitroom/frontend/components/launches/helpers/media.settings.component';
import { Toaster } from '@gitroom/react/toaster/toaster';
import { ShowPostSelector } from '@gitroom/frontend/components/post-url-selector/post.url.selector';
import { NewSubscription } from '@gitroom/frontend/components/layout/new.subscription';
import { Support } from '@gitroom/frontend/components/layout/support';
import { ContinueProvider } from '@gitroom/frontend/components/layout/continue.provider';
import { ContextWrapper } from '@gitroom/frontend/components/layout/user.context';
import { CopilotKit } from '@copilotkit/react-core';
import { MantineWrapper } from '@gitroom/react/helpers/mantine.wrapper';
import { Impersonate } from '@gitroom/frontend/components/layout/impersonate';
import { AnnouncementBanner } from '@gitroom/frontend/components/layout/announcement.banner';
import { Title } from '@gitroom/frontend/components/layout/title';
import { TopMenu } from '@gitroom/frontend/components/layout/top.menu';
import { LanguageComponent } from '@gitroom/frontend/components/layout/language.component';
import { ChromeExtensionComponent } from '@gitroom/frontend/components/layout/chrome.extension.component';
import NotificationComponent from '@gitroom/frontend/components/notifications/notification.component';
import { OrganizationSelector } from '@gitroom/frontend/components/layout/organization.selector';
import { StreakComponent } from '@gitroom/frontend/components/layout/streak.component';
import { PreConditionComponent } from '@gitroom/frontend/components/layout/pre-condition.component';
import { AttachToFeedbackIcon } from '@gitroom/frontend/components/new-layout/sentry.feedback.component';
import { FirstBillingComponent } from '@gitroom/frontend/components/billing/first.billing.component';
import { TrialTracker } from '@gitroom/frontend/components/layout/gtm.component';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

const jakartaSans = Plus_Jakarta_Sans({
  weight: ['600', '500', '700'],
  style: ['normal', 'italic'],
  subsets: ['latin'],
});

export const LayoutComponent = ({ children }: { children: ReactNode }) => {
  const fetch = useFetch();
  const t = useT();
  const [navigationOpen, setNavigationOpen] = useState(false);
  const desktop = useMediaQuery('(min-width: 1024px)');
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const closeNavigation = () => setNavigationOpen(false);

  const { backendUrl, billingEnabled, isGeneral } = useVariables();

  // Feedback icon component attaches Sentry feedback to a top-bar icon when DSN is present
  const searchParams = useSearchParams();
  const load = useCallback(async (path: string) => {
    return await (await fetch(path)).json();
  }, []);
  const { data: user, mutate } = useSWR('/user/self', load, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
    refreshWhenOffline: false,
    refreshWhenHidden: false,
  });

  if (!user) return null;

  return (
    <ContextWrapper user={user}>
      <CopilotKit
        credentials="include"
        runtimeUrl={backendUrl + '/copilot/chat'}
        showDevConsole={false}
      >
        <MantineWrapper>
          <ToolTip />
          <Toaster />
          <TrialTracker />
          <CheckPayment check={searchParams.get('check') || ''} mutate={mutate}>
            <ShowMediaBoxModal />
            <ShowLinkedinCompany />
            <MediaSettingsLayout />
            <ShowPostSelector />
            <PreConditionComponent />
            <NewSubscription />
            <ContinueProvider />
            <div
              className={clsx(
                'flex min-h-dvh w-full min-w-0 flex-col p-2 text-newTextColor lg:p-[12px]',
                jakartaSans.className
              )}
            >
              <div>{user?.admin ? <Impersonate /> : <div />}</div>
              {user.tier === 'FREE' && isGeneral && billingEnabled ? (
                <FirstBillingComponent />
              ) : (
                <>
                  <AnnouncementBanner />
                  <div className="flex min-w-0 flex-1 gap-[8px]">
                    <Support />
                    <div className="hidden w-[80px] shrink-0 flex-col rounded-[12px] bg-newBgColorInner lg:flex">
                      <div
                        id="left-menu"
                        className={clsx(
                          'fixed h-full w-[64px] start-[17px] flex flex-1 top-0',
                          user?.admin && 'pt-[60px] max-h-[1000px]:w-[500px]'
                        )}
                      >
                        <div className="flex flex-col h-full gap-[32px] flex-1 py-[12px]">
                          <Logo />
                          <TopMenu />
                        </div>
                      </div>
                    </div>
                    <div className="blurMe flex min-w-0 flex-1 flex-col gap-px overflow-hidden rounded-[12px] bg-newBgLineColor">
                      <header className="flex min-h-[56px] flex-wrap items-center gap-x-2 bg-newBgColorInner px-2 py-1 lg:h-[80px] lg:flex-nowrap lg:px-[20px] lg:py-0">
                        <button
                          type="button"
                          aria-label={t('open_navigation', 'Open navigation')}
                          aria-expanded={navigationOpen}
                          onClick={() => setNavigationOpen(true)}
                          className="flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-boxHover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-newTextColor/70 lg:hidden"
                        >
                          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none">
                            <path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                          </svg>
                        </button>
                        <Drawer
                          opened={navigationOpen && !desktop}
                          onClose={closeNavigation}
                          title={
                            <>
                              <span className="sr-only">
                                {t('navigation', 'Navigation')}
                              </span>
                              <span aria-hidden="true" className="flex items-center gap-2">
                                <Logo className="size-10 shrink-0" />
                                {isGeneral ? 'Postiz' : 'Gitroom'}
                              </span>
                            </>
                          }
                          closeButtonLabel={t('close_navigation', 'Close navigation')}
                          size="min(21rem, calc(100vw - 1.5rem))"
                          overlayOpacity={0.55}
                          transitionDuration={reducedMotion ? 0 : 200}
                          classNames={{
                            drawer: '!flex !max-h-[100dvh] !flex-col !overflow-hidden !rounded-e-[20px] !bg-newBgColorInner !text-newTextColor',
                            header: '!mb-0 !shrink-0 !gap-3 !border-b !border-newBgLineColor !px-4 !pb-3 !pt-[max(0.75rem,env(safe-area-inset-top))]',
                            title: '!m-0 !min-w-0 !text-xl !font-bold !tracking-tight !text-newTextColor',
                            closeButton: '!size-11 !shrink-0 !rounded-xl !bg-btnSimple !text-newTextColor hover:!bg-boxFocused hover:!text-textItemFocused focus-visible:!ring-2 focus-visible:!ring-inset focus-visible:!ring-newTextColor/70',
                            body: 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]',
                          }}
                        >
                          <nav
                            aria-label={t('navigation', 'Navigation')}
                            className="flex min-h-full flex-col"
                          >
                            <TopMenu compact onNavigate={closeNavigation} />
                          </nav>
                        </Drawer>
                        <div className="flex min-w-0 flex-1 text-lg font-[600] lg:text-[24px]">
                          <Title />
                        </div>
                        <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 text-textItemBlur lg:flex-nowrap lg:gap-[20px]">
                          <StreakComponent />
                          <div className="hidden h-[20px] w-px bg-blockSeparator lg:block" />
                          <OrganizationSelector />
                          <div className="hover:text-newTextColor">
                            <ModeComponent />
                          </div>
                          <div className="hidden h-[20px] w-px bg-blockSeparator lg:block" />
                          <LanguageComponent />
                          <ChromeExtensionComponent />
                          <div className="hidden h-[20px] w-px bg-blockSeparator lg:block" />
                          <AttachToFeedbackIcon />
                          <NotificationComponent />
                        </div>
                      </header>
                      <main className="flex min-w-0 flex-1 flex-col gap-px lg:flex-row">
                        {children}
                      </main>
                    </div>
                  </div>
                </>
              )}
            </div>
          </CheckPayment>
        </MantineWrapper>
      </CopilotKit>
    </ContextWrapper>
  );
};

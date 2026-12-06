import { FC, useCallback, useState } from 'react';
import dayjs from 'dayjs';
import { Calendar, TimeInput } from '@mantine/dates';
import { Popover } from '@mantine/core';
import { Button } from '@gitroom/react/form/button';
import { isUSCitizen } from './isuscitizen.utils';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { newDayjs } from '@gitroom/frontend/components/layout/set.timezone';
import { CalendarIcon } from '@gitroom/frontend/components/ui/icons';
export const DatePicker: FC<{
  date: dayjs.Dayjs;
  onChange: (day: dayjs.Dayjs) => void;
}> = (props) => {
  const { date, onChange } = props;
  const [open, setOpen] = useState(false);
  const t = useT();
  const dateLabel = date.format(isUSCitizen() ? 'MM/DD/YYYY hh:mm A' : 'DD/MM/YYYY HH:mm');

  const changeShow = useCallback(() => {
    setOpen((prev) => !prev);
  }, []);
  const changeDate = useCallback(
    (type: 'date' | 'time') => (day: Date) => {
      onChange(
        newDayjs(
          type === 'time'
            ? date.format('YYYY-MM-DD') + ' ' + newDayjs(day).format('HH:mm:ss')
            : newDayjs(day).format('YYYY-MM-DD') + ' ' + date.format('HH:mm:ss')
        )
      );
    },
    [date, onChange]
  );
  return (
    <Popover
      opened={open}
      onChange={setOpen}
      position="top"
      offset={8}
      withinPortal
      trapFocus
      returnFocus
      zIndex={1100}
      classNames={{ dropdown: '!rounded-xl !border-tableBorder !bg-sixth !text-textColor' }}
    >
      <Popover.Target>
        <button
          type="button"
          aria-label={`${t('schedule_date', 'Schedule date')}: ${dateLabel}`}
          onClick={changeShow}
          className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-lg border border-newTextColor/10 px-2.5 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-newTextColor/70 sm:px-4"
        >
          <CalendarIcon />
          {dateLabel}
        </button>
      </Popover.Target>
      <Popover.Dropdown className="max-h-[calc(100dvh_-_1.5rem)] max-w-[calc(100vw_-_1.5rem)] overflow-auto">
          <Calendar
            onChange={changeDate('date')}
            value={date.toDate()}
            dayClassName={(date, modifiers) => {
              if (modifiers.weekend) {
                return '!text-customColor28';
              }
              if (modifiers.outside) {
                return '!text-gray';
              }
              if (modifiers.selected) {
                return '!text-white !bg-seventh !outline-none';
              }
              return '!text-textColor';
            }}
            classNames={{
              day: 'hover:bg-seventh',
              calendarHeaderControl: 'text-textColor hover:bg-third',
              calendarHeaderLevel: 'text-textColor hover:bg-third', // cell: 'child:!text-textColor'
            }}
          />
          <TimeInput
            onChange={changeDate('time')}
            label="Pick time"
            classNames={{
              label: 'text-textColor py-[12px]',
              input:
                'bg-sixth h-[40px] border border-tableBorder text-textColor rounded-[4px] outline-none',
            }}
            defaultValue={date.toDate()}
          />
          <Button className="mt-[12px]" onClick={changeShow}>
            {t('close', 'Close')}
          </Button>
      </Popover.Dropdown>
    </Popover>
  );
};

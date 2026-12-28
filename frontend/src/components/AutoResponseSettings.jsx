import { useState, useEffect } from 'react';
import api from '../services/api';
import { Clock, Plus, Trash2, CheckCircle, XCircle, Calendar, Globe } from 'lucide-react';
import { formatHolidayDate } from '../utils/holidays';

const CURRENT_YEAR = new Date().getFullYear();

export default function AutoResponseSettings() {
  const [businessHours, setBusinessHours] = useState([]);
  const [holidays, setHolidays] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState(null);
  const [availability, setAvailability] = useState(null);
  // "Load Canadian" fills TWO years (start + next) so next year's floating
  // holidays — Labour Day, Thanksgiving, Good Friday… — exist before the SLA
  // clocks need them (Phase HD, QA 08-25 #3).
  const [loadStartYear, setLoadStartYear] = useState(CURRENT_YEAR);
  const [isLoadingHolidays, setIsLoadingHolidays] = useState(false);
  const loadYears = Number.isInteger(loadStartYear) ? [loadStartYear, loadStartYear + 1] : [CURRENT_YEAR, CURRENT_YEAR + 1];
  const loadYearsLabel = `${loadYears[0]}–${loadYears[1]}`;

  const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    setIsLoading(true);
    try {
      const [hoursRes, holidaysRes, availRes] = await Promise.all([
        api.get('/autoresponse/business-hours'),
        api.get('/autoresponse/holidays'),
        api.get('/autoresponse/availability/check'),
      ]);

      setBusinessHours(hoursRes.data || []);
      setHolidays(holidaysRes.data || []);
      setAvailability(availRes.data || null);
    } catch (error) {
      console.warn('Failed to fetch auto-response settings:', error.message);
      setSaveStatus({ success: false, message: 'Failed to load settings' });
    } finally {
      setIsLoading(false);
    }
  };

  const handleBusinessHoursChange = (index, field, value) => {
    const updated = [...businessHours];
    updated[index] = { ...updated[index], [field]: value };
    setBusinessHours(updated);
  };

  const handleAddBusinessHour = () => {
    setBusinessHours([
      ...businessHours,
      {
        dayOfWeek: 1,
        startTime: '09:00',
        endTime: '17:00',
        isEnabled: true,
        timezone: 'America/Vancouver',
      },
    ]);
  };

  const handleRemoveBusinessHour = (index) => {
    setBusinessHours(businessHours.filter((_, i) => i !== index));
  };

  const handleSaveBusinessHours = async () => {
    try {
      await api.put('/autoresponse/business-hours', { hours: businessHours });
      setSaveStatus({ success: true, message: 'Business hours saved successfully!' });
      setTimeout(() => setSaveStatus(null), 3000);
    } catch (error) {
      setSaveStatus({ success: false, message: error.message || 'Failed to save business hours' });
    }
  };

  const handleAddHoliday = async () => {
    const name = prompt('Holiday name:');
    const date = prompt('Date (YYYY-MM-DD):');
    
    if (!name || !date) return;

    try {
      await api.post('/autoresponse/holidays', {
        name,
        date,
        isRecurring: false,
        country: null,
      });
      setSaveStatus({ success: true, message: 'Holiday added!' });
      fetchData();
    } catch (error) {
      setSaveStatus({ success: false, message: error.message || 'Failed to add holiday' });
    }
  };

  const handleDeleteHoliday = async (id) => {
    if (!confirm('Delete this holiday?')) return;

    try {
      await api.delete(`/autoresponse/holidays/${id}`);
      setSaveStatus({ success: true, message: 'Holiday deleted!' });
      fetchData();
    } catch (error) {
      setSaveStatus({ success: false, message: error.message || 'Failed to delete holiday' });
    }
  };

  // Loaded (Canadian) days are turned off, not deleted: the yearly load would put a deleted one back.
  const handleToggleHoliday = async (holiday) => {
    const turnOn = holiday.isEnabled === false;
    const everyone = holiday.workspaceId ? '' : ' for every team';
    if (!confirm(`Make ${holiday.name} (${formatHolidayDate(holiday.date)}) ${turnOn ? 'a holiday' : 'a working day'}${everyone}?`)) return;
    try {
      await api.put(`/autoresponse/holidays/${holiday.id}`, { isEnabled: turnOn });
      setSaveStatus({ success: true, message: `${holiday.name} is now ${turnOn ? 'a holiday' : 'a working day'}.` });
      fetchData();
    } catch (error) {
      setSaveStatus({ success: false, message: error.message || 'Failed to change the holiday' });
    }
  };

  const handleLoadCanadianHolidays = async () => {
    if (!confirm(`Load Canadian statutory holidays for ${loadYearsLabel}? Existing entries are kept (nothing is duplicated).`)) return;

    setIsLoadingHolidays(true);
    try {
      const res = await api.post('/autoresponse/holidays/load-canadian', { years: loadYears });
      const result = res?.data || {};
      const created = Number(result.created) || 0;
      const skipped = Number(result.skipped) || 0;
      setSaveStatus({
        success: true,
        message: `Canadian holidays ${loadYearsLabel}: ${created} added, ${skipped} already present.`,
      });
      fetchData();
    } catch (error) {
      setSaveStatus({ success: false, message: error.message || 'Failed to load holidays' });
    } finally {
      setIsLoadingHolidays(false);
    }
  };

  if (isLoading) {
    return (
      <div className="bg-card rounded-lg shadow-sm p-6 border border-border">
        <p className="text-muted-foreground">Loading auto-response settings...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Status Banner */}
      {availability && (
        <div className={`p-4 rounded-lg ${availability.isBusinessHours ? 'bg-green-50 dark:bg-green-500/15' : 'bg-yellow-50 dark:bg-yellow-500/15'}`}>
          <div className="flex items-center gap-2">
            {availability.isBusinessHours ? (
              <CheckCircle className="w-5 h-5 text-green-600 dark:text-green-300" />
            ) : (
              <XCircle className="w-5 h-5 text-yellow-600 dark:text-yellow-300" />
            )}
            <div>
              <p className={`font-semibold ${availability.isBusinessHours ? 'text-green-800 dark:text-green-200' : 'text-yellow-800 dark:text-yellow-200'}`}>
                {availability.isBusinessHours ? 'Currently In Business Hours' : 'Currently Outside Business Hours'}
              </p>
              <p className="text-sm text-foreground/85">{availability.reason}</p>
              {availability.isHoliday && (
                <p className="text-sm text-foreground/85">Holiday: {availability.holidayName}</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Business Hours Section */}
      <div className="bg-card rounded-lg shadow-sm p-6 border border-border">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Clock className="w-5 h-5" />
            Business Hours
          </h2>
          <button
            onClick={handleAddBusinessHour}
            className="flex items-center gap-1 text-sm bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 rounded"
          >
            <Plus className="w-4 h-4" />
            Add Hours
          </button>
        </div>

        <div className="space-y-3">
          {businessHours.length === 0 ? (
            <p className="text-muted-foreground text-sm">No business hours configured. Add hours to enable auto-responses.</p>
          ) : (
            businessHours.map((hour, index) => (
              <div key={index} className="flex items-center gap-3 p-3 bg-muted/50 rounded-lg">
                <select
                  value={hour.dayOfWeek}
                  onChange={(e) => handleBusinessHoursChange(index, 'dayOfWeek', parseInt(e.target.value))}
                  className="px-3 py-2 border border-input rounded text-sm"
                >
                  {daysOfWeek.map((day, i) => (
                    <option key={i} value={i}>{day}</option>
                  ))}
                </select>

                <input
                  type="time"
                  value={hour.startTime}
                  onChange={(e) => handleBusinessHoursChange(index, 'startTime', e.target.value)}
                  className="px-3 py-2 border border-input rounded text-sm"
                />

                <span className="text-muted-foreground">to</span>

                <input
                  type="time"
                  value={hour.endTime}
                  onChange={(e) => handleBusinessHoursChange(index, 'endTime', e.target.value)}
                  className="px-3 py-2 border border-input rounded text-sm"
                />

                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={hour.isEnabled}
                    onChange={(e) => handleBusinessHoursChange(index, 'isEnabled', e.target.checked)}
                    className="rounded"
                  />
                  <span className="text-sm">Enabled</span>
                </label>

                <button
                  onClick={() => handleRemoveBusinessHour(index)}
                  className="ml-auto text-red-600 dark:text-red-300 hover:text-red-700 dark:hover:text-red-200 p-1"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))
          )}
        </div>

        <button
          onClick={handleSaveBusinessHours}
          className="mt-4 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded text-sm"
        >
          Save Business Hours
        </button>
      </div>

      {/* Holidays Section */}
      <div className="bg-card rounded-lg shadow-sm p-6 border border-border">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Calendar className="w-5 h-5" />
            Holidays
          </h2>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-muted-foreground" title="First year to load; the following year is loaded too">
              <span>From</span>
              <input
                type="number"
                min={2000}
                max={2099}
                value={Number.isInteger(loadStartYear) ? loadStartYear : ''}
                onChange={(e) => {
                  const next = parseInt(e.target.value, 10);
                  setLoadStartYear(Number.isInteger(next) ? next : NaN);
                }}
                onBlur={() => { if (!Number.isInteger(loadStartYear)) setLoadStartYear(CURRENT_YEAR); }}
                aria-label="First year of Canadian holidays to load"
                className="w-[4.5rem] px-2 py-1 border border-input rounded text-sm tp-focus-ring"
              />
            </label>
            <button
              onClick={handleLoadCanadianHolidays}
              disabled={isLoadingHolidays}
              title="Adds the Canadian statutory holidays for both years; existing entries are kept"
              className="flex items-center gap-1 text-sm bg-purple-600 hover:bg-purple-700 disabled:opacity-60 text-white px-3 py-1 rounded"
            >
              <Globe className="w-4 h-4" />
              {isLoadingHolidays ? 'Loading…' : `Load Canadian (${loadYearsLabel})`}
            </button>
            <button
              onClick={handleAddHoliday}
              className="flex items-center gap-1 text-sm bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 rounded"
            >
              <Plus className="w-4 h-4" />
              Add Holiday
            </button>
          </div>
        </div>

        <p className="mb-3 text-xs text-muted-foreground">
          When a Canadian holiday falls on a weekend, the next working day is added as &ldquo;(observed)&rdquo;. Turn off any day your company works, and its &ldquo;(observed)&rdquo; day too. Shared holidays apply to every team.
        </p>

        <div className="space-y-2">
          {holidays.length === 0 ? (
            <p className="text-muted-foreground text-sm">No holidays configured.</p>
          ) : (
            <div className="max-h-64 overflow-y-auto">
              {holidays.map((holiday) => (
                <div key={holiday.id} className="flex items-center justify-between p-2 hover:bg-muted/50 rounded">
                  <div className="flex-1">
                    <p className={`font-medium text-sm ${holiday.isEnabled === false ? 'text-muted-foreground line-through' : ''}`}>{holiday.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {/* UTC-safe: the DATE column serializes as UTC midnight —
                          `new Date(...).toLocaleDateString()` showed the previous
                          day west of UTC ("Labour Day 8/31", QA 08-25 #3). */}
                      {formatHolidayDate(holiday.date)}
                      {holiday.isRecurring && ' (Recurring)'}
                      {holiday.country && ` - ${holiday.country}`}
                      {holiday.isEnabled === false && ' · working day'}
                    </p>
                  </div>
                  {holiday.country === 'CA' ? (
                    <button
                      type="button"
                      onClick={() => handleToggleHoliday(holiday)}
                      aria-label={`${holiday.isEnabled === false ? 'Turn on' : 'Turn off'} ${holiday.name}`}
                      className="tp-focus-ring rounded px-1.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                    >
                      {holiday.isEnabled === false ? 'Turn on' : 'Turn off'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleDeleteHoliday(holiday.id)}
                      aria-label={`Delete ${holiday.name}`}
                      className="text-red-600 dark:text-red-300 hover:text-red-700 dark:hover:text-red-200 p-1"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Status Messages */}
      {saveStatus && (
        <div className={`flex items-center gap-2 p-4 rounded-lg ${saveStatus.success ? 'bg-green-50 dark:bg-green-500/15 text-green-800 dark:text-green-200' : 'bg-red-50 dark:bg-red-500/15 text-red-800 dark:text-red-200'}`}>
          {saveStatus.success ? <CheckCircle className="w-5 h-5" /> : <XCircle className="w-5 h-5" />}
          <span>{saveStatus.message}</span>
        </div>
      )}
    </div>
  );
}


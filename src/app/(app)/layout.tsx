import { AppChrome } from '@/components/app/AppChrome';
import { CommandPalette } from '@/components/search/CommandPalette';
import { ShellShortcuts } from '@/components/editor/shell-shortcuts';
import { SettingsModal } from '@/components/settings/SettingsModal';
import { FeedbackDialog } from '@/components/app/FeedbackDialog';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-background">
      <AppChrome>{children}</AppChrome>
      <CommandPalette />
      <ShellShortcuts />
      <SettingsModal />
      <FeedbackDialog />
    </div>
  );
}

export const dynamic = 'force-dynamic';
import { BulkUploadComponent } from '@gitroom/frontend/components/bulk-upload/bulk.upload.component';
import { Metadata } from 'next';
import { isGeneralServerSide } from '@gitroom/helpers/utils/is.general.server.side';

export const metadata: Metadata = {
  title: `${isGeneralServerSide() ? 'Postiz' : 'Gitroom'} Bulk Upload`,
  description: '',
};

export default async function Page() {
  return <BulkUploadComponent />;
}

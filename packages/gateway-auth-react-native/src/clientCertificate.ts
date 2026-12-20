import { requireOptionalNativeModule } from "expo";

interface AndroidClientCertificateModule {
  supportsClientCertificateEnrollment?(): boolean;
  hasClientCertificateBinding?(url: string): boolean;
  chooseClientCertificate?(url: string, replace: boolean): Promise<boolean>;
  forgetClientCertificate?(url: string): Promise<void>;
}

function native() {
  return requireOptionalNativeModule<AndroidClientCertificateModule>("T3AccessHandoff");
}

export function supportsClientCertificateEnrollment(): boolean {
  return native()?.supportsClientCertificateEnrollment?.() === true;
}

export function hasClientCertificateBinding(url: string): boolean {
  return native()?.hasClientCertificateBinding?.(url) === true;
}

export async function chooseClientCertificate(url: string, replace = false): Promise<boolean> {
  return (await native()?.chooseClientCertificate?.(url, replace)) === true;
}

export async function forgetClientCertificate(url: string): Promise<void> {
  await native()?.forgetClientCertificate?.(url);
}

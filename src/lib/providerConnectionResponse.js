import { AI_PROVIDERS } from "@/shared/constants/providers";

export function usesAwsCredentialForm(provider) {
  return AI_PROVIDERS[provider]?.credentialForm === "aws";
}

export function toProviderConnectionResponse(connection) {
  const { apiKey, accessToken, refreshToken, idToken, ...safe } = connection;

  if (!connection.providerSpecificData) {
    return safe;
  }

  const providerSpecificData = { ...connection.providerSpecificData };
  for (const field of ["opendesignControlKey", "dpopJwk", "zcodeJwtToken", "zaiBusinessToken", "zaiRefreshToken", "individualCodingPlanApiKey", "teamCodingPlanApiKey", "_captchaVerifyParam"]) {
    delete providerSpecificData[field];
  }
  if (usesAwsCredentialForm(connection.provider)) delete providerSpecificData.sessionToken;
  return { ...safe, providerSpecificData };
}

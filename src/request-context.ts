let currentRequestToken: string | undefined;

export function setCurrentToken(token?: string) {
    currentRequestToken = token;
}

export function getCurrentToken() {
    return currentRequestToken;
}

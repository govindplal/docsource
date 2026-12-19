class FetchError(Exception):
    """A post could not be fetched. permanent=True means retrying won't help (deleted, private)."""

    def __init__(self, message: str, permanent: bool = False):
        super().__init__(message)
        self.permanent = permanent
